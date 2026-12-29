import { useEffect, useRef } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, basicSetup } from 'codemirror';
import { java } from '@codemirror/lang-java';
import { oneDark } from '@codemirror/theme-one-dark';

interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  onBlockedAction?: (type: 'COPY_BLOCKED' | 'PASTE_BLOCKED' | 'CUT_BLOCKED' | 'DROP_BLOCKED') => void;
  readOnly?: boolean;
}

export function CodeEditor({ value, onChange, onBlockedAction, readOnly = false }: CodeEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onBlockedRef = useRef(onBlockedAction);

  onChangeRef.current = onChange;
  onBlockedRef.current = onBlockedAction;

  useEffect(() => {
    if (!containerRef.current) return;

    const blockEvents = EditorView.domEventHandlers({
      copy(e) {
        e.preventDefault();
        onBlockedRef.current?.('COPY_BLOCKED');
        return true;
      },
      cut(e) {
        e.preventDefault();
        onBlockedRef.current?.('CUT_BLOCKED');
        return true;
      },
      paste(e) {
        e.preventDefault();
        onBlockedRef.current?.('PASTE_BLOCKED');
        return true;
      },
      drop(e) {
        e.preventDefault();
        onBlockedRef.current?.('DROP_BLOCKED');
        return true;
      },
      contextmenu(e) {
        e.preventDefault();
        return true;
      },
    });

    const state = EditorState.create({
      doc: value,
      extensions: [
        basicSetup,
        java(),
        oneDark,
        blockEvents,
        EditorState.readOnly.of(readOnly),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: containerRef.current });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [readOnly]);

  // Sync external document changes (e.g. switching exercise)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  return <div ref={containerRef} style={{ height: '100%', width: '100%', overflow: 'hidden' }} />;
}
