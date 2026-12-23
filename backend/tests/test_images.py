import asyncio
import base64
import io
import uuid

import httpx
from fastapi.testclient import TestClient
from PIL import Image, PngImagePlugin

from backend.config import Settings
from backend.main import create_app
from backend.provider import Provider
from backend.worker import Worker
from backend.tests.test_p0 import graph, request_id


def picture(color='red'):
    output = io.BytesIO()
    info = PngImagePlugin.PngInfo()
    info.add_text('private-note', 'should be removed')
    Image.new('RGB', (64, 48), color).save(output, format='PNG', pnginfo=info)
    return 'data:image/png;base64,' + base64.b64encode(output.getvalue()).decode()


def upload(client, color='red'):
    response = client.post('/api/images', json={'requestId': request_id(), 'dataUrl': picture(color)})
    assert response.status_code == 200, response.text
    return response.json()


def with_images(first, second):
    data = graph()
    data['nodes'] += [
        {'id': 'person', 'kind': 'image', 'title': '人物画像', 'prompt': '保持服装', 'imageId': first['id'], 'imageRole': 'character', 'x': 0, 'y': -200},
        {'id': 'room', 'kind': 'image', 'title': '房间', 'prompt': '只参考空间布局', 'imageId': second['id'], 'imageRole': 'background', 'x': 400, 'y': -200}]
    data['edges'] += [
        {'id': 'person-ref', 'source': 'person', 'target': 's1', 'kind': 'image', 'order': 2},
        {'id': 'room-ref', 'source': 'room', 'target': 's1', 'kind': 'image', 'order': 1}]
    return data


def test_image_upload_is_idempotent_normalized_and_validated(tmp_path):
    app = create_app(Settings(directory=tmp_path, worker_enabled=False))
    with TestClient(app) as client:
        body = {'requestId': request_id(), 'dataUrl': picture()}
        response = client.post('/api/images', json=body)
        assert response.status_code == 200
        image = response.json()
        assert client.post('/api/images', json=body).json() == image
        assert client.post('/api/images', json={**body, 'dataUrl': picture('blue')}).status_code == 409
        assert upload(client)['id'] == image['id']
        asset = client.get(image['url'])
        assert asset.status_code == 200 and asset.headers['content-type'] == 'image/png'
        loaded = Image.open(io.BytesIO(asset.content))
        assert loaded.size == (64, 48) and 'private-note' not in loaded.info
        for invalid in ['data:image/svg+xml;base64,PHN2Zy8+', 'data:image/png;base64,bm90LWltYWdl', 'data:image/png;base64,%%%']:
            assert client.post('/api/images', json={'requestId': request_id(), 'dataUrl': invalid}).status_code == 422
        assert client.get('/api/images/not-valid').status_code == 404
        assert client.post('/api/images', headers={'Origin': 'https://evil.test'}, json=body).status_code == 403


def test_image_order_and_snapshots_survive_replacement_and_node_deletion(tmp_path):
    app = create_app(Settings(directory=tmp_path, worker_enabled=False))
    with TestClient(app) as client:
        person, room = upload(client), upload(client, 'blue')
        data = with_images(person, room)
        project = client.post('/api/projects', json={'requestId': request_id(), 'graph': data}).json()
        body = {'requestId': request_id(), 'projectId': project['id'], 'revision': 1, 'sceneIds': ['s1']}
        response = client.post('/api/runs', json=body)
        assert response.status_code == 200, response.text
        run = response.json()[0]
        assert [r['id'] for r in run['snapshot']['references']] == [room['id'], person['id']]
        assert '[Picture 1 / 参考图 1 · 场景：房间]\n只参考空间布局' in run['snapshot']['finalPrompt']
        assert run['snapshot']['referenceTransport'] == 'demo-only'
        assert client.post('/api/runs', json=body).json() == [run]
        replacement = upload(client, 'green')
        data['nodes'][-2]['imageId'] = replacement['id']
        data['nodes'] = [n for n in data['nodes'] if n['id'] != 'room']
        data['edges'] = [e for e in data['edges'] if e['source'] != 'room']
        assert client.put(f"/api/projects/{project['id']}", json={'requestId': request_id(), 'revision': 1, 'graph': data}).status_code == 200
        assert client.get('/api/runs', params={'projectId': project['id']}).json()[0]['snapshot'] == run['snapshot']
        assert client.get(room['url']).status_code == 200
        assert client.get(person['url']).status_code == 200


def test_live_images_upload_and_submit_via_video_uploads(tmp_path):
    app = create_app(Settings(directory=tmp_path, mode='live', api_key='test-key', worker_enabled=False))
    with TestClient(app) as client:
        cfg = client.get('/api/config').json()
        assert cfg['referenceImages']['liveReady'] is True and cfg['referenceImages']['maxCount'] == 9
        person, room = upload(client), upload(client, 'blue')
        data = with_images(person, room)
        project = client.post('/api/projects', json={'requestId': request_id(), 'graph': data}).json()
        runs = client.post('/api/runs', json={'requestId': request_id(), 'projectId': project['id'], 'revision': 1, 'sceneIds': ['s2', 's1']}).json()
        run_s1 = next(r for r in runs if r['sceneId'] == 's1')
        assert run_s1['snapshot']['referenceTransport'] == 'video_uploads'
        assert [r['id'] for r in run_s1['snapshot']['references']] == [room['id'], person['id']]

        uploaded_bodies, gen_payloads = [], []
        def handler(request):
            assert request.headers.get('authorization') == 'Bearer test-key'
            if request.url.path == '/v2/video_uploads':
                assert request.headers.get('content-type', '').startswith('multipart/form-data')
                uploaded_bodies.append(request.content)
                idx = len(uploaded_bodies)
                return httpx.Response(200, json={'id': f'm{idx}.png', 'url': f'https://cdn.example.com/u{idx}.png?sig={idx}'})
            if request.url.path == '/v2/video_generation':
                gen_payloads.append(__import__('json').loads(request.content))
                return httpx.Response(200, json={'task_id': 'live-ref-task'})
            return httpx.Response(200, json={'task': {'status': 'canceled'}})

        async def exercise():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as remote:
                worker = Worker(app.state.store, app.state.settings, Provider(app.state.settings, remote))
                await worker.step(run_s1['id'])
                app.state.store.update_run(run_s1['id'], next_at=0)
                await worker.step(run_s1['id'])
        asyncio.run(exercise())

        assert len(uploaded_bodies) == 2
        assert len(gen_payloads) == 1
        assert gen_payloads[0]['model'] == 'minimax-h3-2K'
        assert gen_payloads[0]['resolution'] == '2K'
        assert gen_payloads[0]['content'] == [
            {'type': 'text', 'text': run_s1['snapshot']['finalPrompt']},
            {'type': 'image_url', 'role': 'reference_image', 'image_url': {'url': 'https://cdn.example.com/u1.png?sig=1'}},
            {'type': 'image_url', 'role': 'reference_image', 'image_url': {'url': 'https://cdn.example.com/u2.png?sig=2'}},
        ]
        final_s1 = next(r for r in client.get('/api/runs', params={'projectId': project['id']}).json() if r['id'] == run_s1['id'])
        assert final_s1['status'] == 'cancelled'


def test_live_image_upload_failure_or_limit_never_submits_generation(tmp_path):
    app = create_app(Settings(directory=tmp_path, mode='live', api_key='test-key', worker_enabled=False))
    with TestClient(app) as client:
        person, room = upload(client), upload(client, 'blue')
        data = with_images(person, room)
        project = client.post('/api/projects', json={'requestId': request_id(), 'graph': data}).json()
        run = client.post('/api/runs', json={'requestId': request_id(), 'projectId': project['id'], 'revision': 1, 'sceneIds': ['s1']}).json()[0]
        calls = []
        def fail_upload(request):
            calls.append(request.url.path)
            return httpx.Response(503)

        async def exercise():
            async with httpx.AsyncClient(transport=httpx.MockTransport(fail_upload)) as remote:
                worker = Worker(app.state.store, app.state.settings, Provider(app.state.settings, remote))
                await worker.step(run['id'])
        asyncio.run(exercise())
        assert calls == ['/v2/video_uploads']
        row = client.get('/api/runs', params={'projectId': project['id']}).json()[0]
        assert row['status'] == 'failed' and '未创建视频生成任务' in row['error']

        # Missing local file before Worker.step fails immediately without HTTP calls
        run2 = client.post('/api/runs', json={'requestId': request_id(), 'projectId': project['id'], 'revision': 1, 'sceneIds': ['s1']}).json()[0]
        (app.state.store.images / f"{room['id']}.png").unlink()
        calls.clear()
        async def exercise2():
            async with httpx.AsyncClient(transport=httpx.MockTransport(fail_upload)) as remote:
                worker = Worker(app.state.store, app.state.settings, Provider(app.state.settings, remote))
                await worker.step(run2['id'])
        asyncio.run(exercise2())
        assert calls == []
        row2 = next(r for r in client.get('/api/runs', params={'projectId': project['id']}).json() if r['id'] == run2['id'])
        assert row2['status'] == 'failed' and '缺失' in row2['error']

        # Reject > 9 reference images atomically before creating any run
        many = graph()
        for i in range(10):
            img_id = person['id']
            many['nodes'].append({'id': f'img{i}', 'kind': 'image', 'title': f'图{i}', 'prompt': '', 'imageId': img_id, 'imageRole': 'character', 'x': 0, 'y': 0})
            many['edges'].append({'id': f'e_img{i}', 'source': f'img{i}', 'target': 's1', 'kind': 'image', 'order': i})
        proj_many = client.post('/api/projects', json={'requestId': request_id(), 'graph': many}).json()
        resp = client.post('/api/runs', json={'requestId': request_id(), 'projectId': proj_many['id'], 'revision': 1, 'sceneIds': ['s1', 's2']})
        assert resp.status_code == 422 and '9' in resp.text
        assert client.get('/api/runs', params={'projectId': proj_many['id']}).json() == []


def test_live_image_upload_retries_transient_transport_error(tmp_path):
    settings = Settings(directory=tmp_path, mode='live', api_key='test-key', worker_enabled=False)
    assert settings.trust_env is True
    assert Settings(directory=tmp_path / 'no_env', trust_env=False).trust_env is False
    app = create_app(settings)
    with TestClient(app) as client:
        person, room = upload(client), upload(client, 'blue')
        data = with_images(person, room)
        project = client.post('/api/projects', json={'requestId': request_id(), 'graph': data}).json()
        run = client.post('/api/runs', json={'requestId': request_id(), 'projectId': project['id'], 'revision': 1, 'sceneIds': ['s1']}).json()[0]

        upload_attempts, gen_calls = 0, 0
        def handler(request):
            nonlocal upload_attempts, gen_calls
            if request.url.path == '/v2/video_uploads':
                upload_attempts += 1
                if upload_attempts == 1:
                    raise httpx.ConnectError('transient reset', request=request)
                return httpx.Response(200, json={'id': 'ok.png', 'url': 'https://cdn.example.com/ok.png'})
            gen_calls += 1
            return httpx.Response(200, json={'task_id': 'retried-task'})

        async def exercise():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as remote:
                worker = Worker(app.state.store, app.state.settings, Provider(app.state.settings, remote))
                await worker.step(run['id'])
        asyncio.run(exercise())
        assert upload_attempts == 3 and gen_calls == 1
        row = client.get('/api/runs', params={'projectId': project['id']}).json()[0]
        assert row['status'] == 'generating' and row['taskId'] == 'retried-task'

        # Persistent TransportError reports safe exception class name without creating generation task
        run_fail = client.post('/api/runs', json={'requestId': request_id(), 'projectId': project['id'], 'revision': 1, 'sceneIds': ['s1']}).json()[0]
        def always_drop(request):
            if request.url.path == '/v2/video_generation':
                raise AssertionError('must not call video_generation')
            raise httpx.ConnectError('persistent reset', request=request)
        async def exercise_fail():
            async with httpx.AsyncClient(transport=httpx.MockTransport(always_drop)) as remote:
                worker = Worker(app.state.store, app.state.settings, Provider(app.state.settings, remote))
                await worker.step(run_fail['id'])
        asyncio.run(exercise_fail())
        failed = next(r for r in client.get('/api/runs', params={'projectId': project['id']}).json() if r['id'] == run_fail['id'])
        assert failed['status'] == 'failed' and 'ConnectError' in failed['error']


def test_invalid_image_edges_and_missing_files_are_rejected(tmp_path):
    app = create_app(Settings(directory=tmp_path, worker_enabled=False))
    with TestClient(app) as client:
        data = with_images(upload(client), upload(client, 'blue'))
        data['edges'][-1]['source'] = 'note'
        assert client.post('/api/projects', json={'requestId': request_id(), 'graph': data}).status_code == 422
        data['edges'][-1]['source'] = 'room'
        data['nodes'][-1]['imageId'] = 'a' * 64
        project = client.post('/api/projects', json={'requestId': request_id(), 'graph': data}).json()
        response = client.post('/api/runs', json={'requestId': request_id(), 'projectId': project['id'], 'revision': 1, 'sceneIds': ['s1']})
        assert response.status_code == 422 and '缺失' in response.text
        assert client.get('/api/runs', params={'projectId': project['id']}).json() == []
