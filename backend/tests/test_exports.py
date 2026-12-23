import asyncio
import re
import subprocess

import imageio_ffmpeg
from fastapi.testclient import TestClient

from backend.config import Settings
from backend.exports import ExportWorker
from backend.main import create_app
from backend.tests.test_p0 import create, generate, request_id


def make_clip(path, color, size, rate, audio):
    audio_args = ["-f", "lavfi", "-i", "sine=frequency=880:sample_rate=44100", "-c:a", "aac"] if audio else []
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error", "-f", "lavfi", "-i",
                    f"color=c={color}:s={size}:r={rate}", *audio_args, "-t", "1", "-c:v", "libx264",
                    str(path)], check=True, timeout=15)


def test_export_locks_order_and_versions_and_renders_mixed_local_media(tmp_path):
    app = create_app(Settings(directory=tmp_path, mode="demo", worker_enabled=False))
    store = app.state.store
    with TestClient(app) as client:
        project = create(client)
        project_id = project["id"]
        first, second = generate(client, project, ["s1", "s2"])
        alternate = generate(client, project, ["s1"])[0]
        for run in (first, second, alternate):
            store.update_run(run["id"], status="saved")
        body = {"requestId": request_id(), "projectId": project_id, "revision": 1,
                "sequenceStart": "s1", "runIds": [alternate["id"], second["id"]]}
        response = client.post("/api/exports", json=body)
        assert response.status_code == 422 and "镜头二" in response.json()["detail"]
        graph = project["graph"]
        graph["selectedVersions"] = {"s1": alternate["id"], "s2": second["id"]}
        assert client.put(f"/api/projects/{project_id}", json={"requestId": request_id(), "revision": 1, "graph": graph}).status_code == 200
        assert client.post("/api/exports", json=body).status_code == 409
        body["revision"] = 2
        assert client.post("/api/exports", json={**body, "runIds": [first["id"], second["id"]]}).status_code == 409
        assert client.post("/api/exports", json={**body, "sequenceStart": "s2"}).status_code == 422
        lost_file = client.post("/api/exports", json=body)
        assert lost_file.status_code == 422 and "镜头一" in lost_file.json()["detail"]

        make_clip(store.assets / f"{alternate['id']}.mp4", "red", "320x180", 24, False)
        make_clip(store.assets / f"{second['id']}.mp4", "blue", "640x480", 25, True)
        queued = client.post("/api/exports", json=body)
        assert queued.status_code == 202, queued.text
        result = queued.json()
        assert [c["runId"] for c in result["clips"]] == body["runIds"]
        assert [c["version"] for c in result["clips"]] == [2, 1]
        assert client.post("/api/exports", json=body).json() == result
        assert client.post("/api/exports", json={**body, "runIds": list(reversed(body["runIds"]))}).status_code == 409

        graph["selectedVersions"]["s1"] = first["id"]
        assert client.put(f"/api/projects/{project_id}", json={"requestId": request_id(), "revision": 2, "graph": graph}).status_code == 200
        asyncio.run(ExportWorker(store).step())
        exports = client.get("/api/exports", params={"projectId": project_id}).json()
        assert len(exports) == 1 and exports[0]["status"] == "ready", exports
        assert exports[0]["clips"] == result["clips"]
        assert client.get(exports[0]["assetUrl"], headers={"Range": "bytes=0-31"}).status_code == 206
        download = client.get(exports[0]["assetUrl"], params={"download": True})
        assert download.status_code == 200 and "attachment" in download.headers["content-disposition"]
        final = store.exports / f"{result['id']}.mp4"
        details = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-i", str(final)], capture_output=True, text=True, timeout=10).stderr
        assert "1280x720" in details and "48000 Hz, stereo" in details
        duration = re.search(r"Duration: 00:00:(\d+\.\d+)", details)
        assert duration and abs(float(duration[1]) - 2) <= 0.015, details
        for position, channel in (("0.4", 0), ("1.4", 2)):
            pixel = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-ss", position, "-i", str(final),
                                    "-frames:v", "1", "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"],
                                   capture_output=True, check=True, timeout=10).stdout
            assert pixel[channel] > 200 and pixel[2 - channel] < 35, pixel
