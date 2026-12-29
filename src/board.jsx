import React from 'react';
import { createRoot } from 'react-dom/client';
import { Excalidraw, serializeAsJSON, exportToCanvas } from '@excalidraw/excalidraw';

window.mountBoard = (source, theme, paper, onPaper, ready) => {
  const scene = source ? JSON.parse(source) : {};
  // Use the host's paper underneath the canvas without saving theme colors.
  const state = scene.appState || {};
  if (!state.viewBackgroundColor || paper === 'auto' || (!paper && /^#(?:fff|ffffff)$/i.test(state.viewBackgroundColor)))
    state.viewBackgroundColor = 'transparent';
  const initialData = {...scene, appState:state, scrollToContent:true};
  const root = createRoot(document.getElementById('board'));
  window.unmountBoard = () => root.unmount();
  window.setBoardTheme = theme => root.render(<Excalidraw
    initialData={initialData}
    autoFocus handleKeyboardGlobally theme={theme}
    onChange={(_, current) => onPaper(current.viewBackgroundColor)}
    validateEmbeddable={() => false}
    onLinkOpen={(_,event) => event.preventDefault()}
    UIOptions={{canvasActions:{saveToActiveFile:false,export:false,saveAsImage:false,toggleTheme:false}}}
    excalidrawAPI={api => {
      window.setPaper = color => api.updateScene({appState:{viewBackgroundColor:color}});
      window.snapshot = async () => {
        const elements = api.getSceneElements();
        if (!elements.length) throw Error('Draw something first.');
        const files = api.getFiles();
        const appState = {...api.getAppState(), exportBackground:api.getAppState().viewBackgroundColor !== 'transparent', exportWithDarkMode:false};
        const data = serializeAsJSON(elements, appState, files, 'local');
        const canvas = await exportToCanvas({elements, appState, files, maxWidthOrHeight: 2048});
        return {data, transparent:!appState.exportBackground, src:canvas.toDataURL('image/png')};
      };
      ready();
    }}
  />);
  window.setBoardTheme(theme);
};
