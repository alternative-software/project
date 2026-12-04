// Редактор кода на CodeMirror 6: подсветка, поиск, история правок отдельно для каждого файла,
// запись агентом «вживую» и сохранение по Ctrl/Cmd+S.
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, highlightSpecialChars } from '@codemirror/view';
import { EditorState, Compartment } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching, foldGutter, foldKeymap, indentUnit } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';

const theme = EditorView.theme(
  {
    '&': { color: '#d9d9de', backgroundColor: '#0a0a0b', fontSize: '12.5px', height: '100%' },
    '.cm-scroller': { fontFamily: "'Geist Mono', ui-monospace, Menlo, Consolas, monospace", lineHeight: '1.6' },
    '.cm-content': { caretColor: '#ececef', padding: '10px 0' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#ececef' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'rgba(79,140,255,0.28)' },
    '.cm-gutters': { backgroundColor: '#0a0a0b', color: '#4b4b53', border: 'none', paddingRight: '6px' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: '#a5a5ae' },
    '.cm-activeLine': { backgroundColor: 'rgba(255,255,255,0.025)' },
    '.cm-foldPlaceholder': { backgroundColor: '#1c1c20', border: 'none', color: '#a5a5ae' },
    '.cm-matchingBracket': { backgroundColor: 'rgba(79,140,255,0.18)', outline: 'none' },
    '.cm-selectionMatch': { backgroundColor: 'rgba(255,255,255,0.07)' },
    '.cm-searchMatch': { backgroundColor: 'rgba(245,165,36,0.22)', outline: '1px solid rgba(245,165,36,0.4)' },
    '.cm-panels': { backgroundColor: '#101012', color: '#ececef', borderTop: '1px solid #222226' },
    '.cm-panels.cm-panels-top': { borderBottom: '1px solid #222226' },
    '.cm-panel input, .cm-panel button': { fontFamily: 'inherit', fontSize: '12px' },
    '.cm-textfield': { backgroundColor: '#161619', border: '1px solid #2d2d33', borderRadius: '5px', color: '#ececef' },
    '.cm-button': { backgroundImage: 'none', backgroundColor: '#1c1c20', border: '1px solid #2d2d33', borderRadius: '5px', color: '#ececef' },
    '.cm-tooltip': { backgroundColor: '#161619', border: '1px solid #2d2d33', borderRadius: '6px' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'rgba(79,140,255,0.25)', color: '#ececef' },
  },
  { dark: true }
);

const highlight = HighlightStyle.define([
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#62626b', fontStyle: 'italic' },
  { tag: [t.tagName, t.angleBracket], color: '#7aa8ff' },
  { tag: [t.attributeName, t.propertyName], color: '#9fc3ff' },
  { tag: [t.string, t.attributeValue, t.special(t.string)], color: '#93d3a7' },
  { tag: [t.number, t.integer, t.float, t.unit, t.color], color: '#f0b679' },
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier], color: '#d4a6ff' },
  { tag: [t.className, t.typeName, t.namespace], color: '#f2cf86' },
  { tag: [t.variableName, t.definition(t.variableName)], color: '#e4e4e8' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#86d6e6' },
  { tag: [t.atom, t.bool, t.null, t.self], color: '#f0b679' },
  { tag: [t.punctuation, t.separator, t.bracket, t.operator], color: '#8b8b94' },
  { tag: [t.heading], color: '#ececef', fontWeight: '600' },
  { tag: [t.emphasis], fontStyle: 'italic' },
  { tag: [t.strong], fontWeight: '600' },
  { tag: [t.link, t.url], color: '#7aa8ff' },
  { tag: [t.invalid], color: '#f05252' },
]);

function languageFor(path) {
  const ext = (/\.([a-z0-9]+)$/i.exec(path) || [])[1]?.toLowerCase();
  if (ext === 'html' || ext === 'svg' || ext === 'xml') return html();
  if (ext === 'css') return css();
  if (ext === 'js' || ext === 'mjs') return javascript();
  if (ext === 'json' || ext === 'webmanifest') return json();
  if (ext === 'md') return markdown();
  return [];
}

export function createEditor(parent, { onChange, onSave } = {}) {
  const language = new Compartment();
  const readOnly = new Compartment();
  const states = new Map();
  let current = null;
  let silent = false;

  const saveKeys = keymap.of([
    {
      key: 'Mod-s',
      preventDefault: true,
      run: () => {
        if (current) onSave?.(current);
        return true;
      },
    },
  ]);

  const base = [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter({ openText: '⌄', closedText: '›' }),
    drawSelection(),
    indentOnInput(),
    indentUnit.of('  '),
    EditorState.tabSize.of(2),
    bracketMatching(),
    closeBrackets(),
    autocompletion(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    syntaxHighlighting(highlight),
    EditorView.lineWrapping,
    theme,
    saveKeys,
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, indentWithTab]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && !silent && current) onChange?.(current, u.state.doc.toString());
    }),
  ];

  function makeState(path, text, ro) {
    return EditorState.create({ doc: text, extensions: [...base, language.of(languageFor(path)), readOnly.of([EditorState.readOnly.of(ro), EditorView.editable.of(!ro)])] });
  }

  const view = new EditorView({ parent, state: makeState('x.txt', '', true) });

  return {
    view,
    get path() {
      return current;
    },
    // Открыть файл. Если он уже открывался — вернётся с историей правок и выделением.
    open(path, text, { ro = false } = {}) {
      if (current) states.set(current, view.state);
      let st = states.get(path);
      if (!st || (text != null && st.doc.toString() !== text)) st = makeState(path, text ?? '', ro);
      current = path;
      silent = true;
      view.setState(st);
      silent = false;
      this.setReadOnly(ro);
    },
    // Заменить содержимое файла (например, после работы агента), не трогая остальные вкладки.
    replace(path, text) {
      if (path === current) {
        silent = true;
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
        silent = false;
      } else if (states.has(path)) {
        states.set(path, makeState(path, text, false));
      }
    },
    // Дописать текст в конец — так показываем файл, пока агент его пишет.
    append(path, text) {
      if (path === current) {
        silent = true;
        const end = view.state.doc.length;
        view.dispatch({ changes: { from: end, insert: text }, effects: EditorView.scrollIntoView(end + text.length, { y: 'end' }) });
        silent = false;
      } else {
        const st = states.get(path);
        if (st) states.set(path, st.update({ changes: { from: st.doc.length, insert: text } }).state);
      }
    },
    text(path = current) {
      if (path === current) return view.state.doc.toString();
      return states.get(path)?.doc.toString() ?? null;
    },
    setReadOnly(ro) {
      view.dispatch({ effects: readOnly.reconfigure([EditorState.readOnly.of(ro), EditorView.editable.of(!ro)]) });
    },
    forget(path) {
      states.delete(path);
      if (path === current) current = null;
    },
    focus() {
      view.focus();
    },
  };
}
