import { Clapperboard, ArrowLeft } from 'lucide-react';
import { App } from './App';
import { createApi } from './api';
import canvasStyles from 'shotweave:canvas-styles';

const panelId = 'shotweave-canvas';
const api = createApi({ prefix: '/shotweave', storageNamespace: 'shotweave:dsh:' });
const dict = {
  zh: { name: '镜织 ShotWeave', back: '返回对话' },
  en: { name: 'ShotWeave', back: 'Back to conversation' },
};
type Translate = (key: keyof typeof dict.en) => string;
type Slot = { name: 'main'; key: string; locale: string } | { name: 'sidebar.panellist'; id: string; order: number; label: () => string };
type Context = {
  locale: { register(ns: string, dictionaries: typeof dict): () => void; bind(ns: string): Translate };
  layout: { selectPanel(panel: null): void };
  slots: {
    inject(name: Slot['name'], register: () => () => void): () => void;
    register<T extends object>(options: Slot, component: (props: T) => React.JSX.Element): () => void;
  };
  effect(register: () => () => void, label: string): void;
};

const css = `
@scope (.shotweave-dsh-panel) {
  :scope {
    display: flex; flex-direction: column; height: 100%; min-height: 0; min-width: 0;
    color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base);
  }
  .shotweave-dsh-nav {
    display: flex; flex: none; align-items: center; gap: 12px; min-height: 34px;
    padding: 3px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1);
    padding-inline-start: max(12px, var(--dsh-frame-leading-clearance, 0px));
    font-size: 12px;
  }
  .shotweave-dsh-nav button {
    display: inline-flex; align-items: center; gap: 6px; border: 0; border-radius: 6px;
    padding: 5px 7px; background: none; color: var(--dsw-alias-label-secondary); cursor: pointer;
    font: inherit;
  }
  .shotweave-dsh-nav button:hover { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
  .shotweave-dsh-nav button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); }
  .shotweave-dsh-canvas { flex: 1; min-height: 0; min-width: 0; contain: layout paint; container-type: inline-size; }
}
@scope (.shotweave-dsh-canvas) {
  ${canvasStyles}
  .application { height: 100%; }
  .dialog { max-height: 100%; }
  @container (max-width: 850px) {
    .application { height: 100%; min-height: 0; overflow: auto; }
    .home { flex: none; }
  }
}
`;

function PanelIcon({ size }: { size: number }) { return <Clapperboard size={size} aria-hidden="true" />; }

export const inject = ['slots', 'layout', 'locale'];

export function apply(ctx: Context) {
  ctx.effect(() => ctx.locale.register(panelId, dict), 'shotweave: translations');
  const t = ctx.locale.bind(panelId);
  function Panel({ t }: { t: Translate }) {
    return <div className="shotweave-dsh-panel">
      <style>{css}</style>
      <header className="shotweave-dsh-nav">
        <button type="button" onClick={() => ctx.layout.selectPanel(null)}><ArrowLeft size={14} aria-hidden="true" />{t('back')}</button>
        <strong>{t('name')}</strong>
      </header>
      <div className="shotweave-dsh-canvas"><App api={api} embedded /></div>
    </div>;
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panelId, locale: panelId }, Panel));
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: panelId, order: 20, label: () => t('name') }, PanelIcon));
}
