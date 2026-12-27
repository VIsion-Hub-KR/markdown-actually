import { isNative } from './native';
import { isWindows } from './platform';

/** The Mac window has no title bar of its own: the toolbar takes its place (#126). */
export const inTitleBar = () => isNative() && !isWindows();

/** Attribute for a box that moves the window: `deep` = from anything in it but its controls, '' = only from the box itself. */
export const dragRegion = (value: 'deep' | 'false' | '') => inTitleBar() ? { 'data-tauri-drag-region': value } : {};
