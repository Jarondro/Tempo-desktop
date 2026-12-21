import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

export interface UpdaterControlsApi {
  getState: () => Promise<unknown>;
  onState: (listener: (state: unknown) => void) => () => void;
  action: (type: string, payload?: unknown) => void;
}

const api: UpdaterControlsApi = {
  getState: () => ipcRenderer.invoke('tempo:updater-get-state'),
  onState: (listener) => {
    const wrapped = (_event: IpcRendererEvent, state: unknown) => {
      listener(state);
    };
    ipcRenderer.on('tempo:updater-state', wrapped);
    return () => ipcRenderer.off('tempo:updater-state', wrapped);
  },
  action: (type, payload) => {
    ipcRenderer.send('tempo:updater-action', type, payload);
  },
};

contextBridge.exposeInMainWorld('tempoUpdaterControls', api);
