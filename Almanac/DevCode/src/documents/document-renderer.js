// Loaded only when a document needs Markdown rendering.
import Vditor from 'vditor';
import 'vditor/dist/index.css';
import { renderEditorCharts } from './mermaid-render.js';

// Both the IR adapter and theme refresh use the same lazy renderer as reading.
Vditor.mermaidRender.render = renderEditorCharts;
export { Vditor };
export { renderReading } from './reading.js';
export { bindEditorCharts, warmLeadingChart } from './mermaid-render.js';
