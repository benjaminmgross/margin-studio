import React, { useLayoutEffect, useRef } from 'react';
import { createEditor, renderCommentInto } from './editor.js';

export function CommentMarkdown({ text, as: Element = 'div', className = '', label, file }) {
  const element = useRef(null);
  useLayoutEffect(() => {
    renderCommentInto(element.current, text, undefined, file);
  }, [text, file]);
  return <Element ref={element} className={'comment-markdown ' + className} aria-label={label} />;
}

export function InstructionEditor({ ask, value, onChange, onSend, onClose, inputRef }) {
  const mount = useRef(null);
  const editor = useRef(null);
  // The dialog can reopen after a failed send. Seed the recovered draft once
  // and let CodeMirror own the cursor and undo history while the writer types.
  const draft = useRef(value);
  draft.current = value;
  useLayoutEffect(() => {
    const instance = createEditor(
      mount.current,
      draft.current,
      {
        file: ask.file,
        change: onChange,
      },
      { label: 'Inline instruction', hint: 'What would you like to investigate?' },
    );
    editor.current = instance;
    inputRef.current = instance.view.contentDOM;
    return () => {
      instance.destroy();
      inputRef.current = null;
      editor.current = null;
    };
  }, [ask, inputRef, onChange]);

  return (
    <div
      className="comment-input"
      ref={mount}
      onKeyDownCapture={(event) => {
        if (event.nativeEvent.isComposing || editor.current?.view.composing) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          if (event.shiftKey) {
            const { view } = editor.current;
            view.dispatch(view.state.replaceSelection('\n'), {
              scrollIntoView: true,
              userEvent: 'input',
            });
          } else onSend(editor.current.text);
        }
      }}
    />
  );
}
