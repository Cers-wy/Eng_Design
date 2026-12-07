import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { bracketMatching, foldCode, foldGutter, HighlightStyle, indentUnit, syntaxHighlighting, syntaxTree, unfoldCode } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, placeholder } from '@codemirror/view';
import { tags } from '@lezer/highlight';

const jsonHighlight = HighlightStyle.define([
  { tag: tags.propertyName, class: 'json-key' },
  { tag: tags.string, class: 'json-string' },
  { tag: [tags.number, tags.bool, tags.null], class: 'json-literal' },
  { tag: tags.bracket, class: 'json-bracket' },
]);

export { syntaxTree };

export function createJsonEditor({ host, isMac, formatEditor, onChange, saved }) {
  if (saved) return new EditorView({ parent: host, ...saved });
  return new EditorView({
    parent: host,
    extensions: [
      lineNumbers(), highlightActiveLineGutter(), highlightActiveLine(), drawSelection(), bracketMatching(),
      history(), json(), foldGutter(), indentUnit.of('  '), syntaxHighlighting(jsonHighlight),
      EditorState.phrases.of({
        'Fold line': '折叠代码块', 'Unfold line': '展开代码块', 'folded code': '已折叠的代码块',
        unfold: '展开代码块', 'Folded lines': '已折叠行', 'Unfolded lines': '已展开行', to: '至',
      }),
      placeholder('粘贴 JSON，或导入文件'),
      EditorView.contentAttributes.of({ 'aria-label': 'JSON 编辑器', 'aria-describedby': 'json-status', spellcheck: 'false' }),
      keymap.of([
        { key: isMac ? 'Cmd-Enter' : 'Ctrl-Enter', preventDefault: true, run: () => { formatEditor(); return true; } },
        { key: 'Ctrl-Shift-[', mac: 'Cmd-Alt-[', run: foldCode },
        { key: 'Ctrl-Shift-]', mac: 'Cmd-Alt-]', run: unfoldCode },
        ...defaultKeymap, ...historyKeymap,
      ]),
      EditorView.updateListener.of(update => { if (update.docChanged) onChange(); }),
    ],
  });
}
