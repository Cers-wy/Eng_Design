import { call, native } from './core/api.js';
import releaseIcon from '../src-tauri/icons/icon.png';
import developmentIcon from '../src-tauri/icons/dev/256x256.png';

// Ask the running binary so packaged debug builds use the same branding as tauri dev.
export const development = native ? await call('development_build') : import.meta.env.DEV;
export const appIconUrl = development ? developmentIcon : releaseIcon;
document.querySelector('link[rel="icon"]').href = appIconUrl;
