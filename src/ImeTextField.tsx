import { useEffect, useRef } from 'react';
import type { InputHTMLAttributes, TextareaHTMLAttributes } from 'react';

type FieldElement = HTMLInputElement | HTMLTextAreaElement;
type ManagedEvents = 'value' | 'defaultValue' | 'onChange' | 'onCompositionStart' | 'onCompositionEnd' | 'onBlur' | 'onKeyDown';
type ValueProps = { value: string; onValueChange: (value: string) => void };

// Keep the browser's composition buffer local. Canvas updates and autosave must
// only see committed text, so delayed node props cannot replace a candidate.
function useImeText<T extends FieldElement>(value: string, onValueChange: (value: string) => void) {
  const field = useRef<T | null>(null);
  const composing = useRef(false);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commit = useRef(onValueChange); commit.current = onValueChange;
  useEffect(() => () => { if (pending.current) clearTimeout(pending.current); }, []);
  function cancelPending() {
    if (pending.current) clearTimeout(pending.current);
    pending.current = null;
  }
  const published = useRef(value);
  useEffect(() => {
    if (!composing.current && !pending.current) {
      published.current = value;
      if (field.current && field.current.value !== value) field.current.value = value;
    }
  }, [value]);
  function publish(next: string) {
    if (next === published.current) return;
    published.current = next;
    commit.current(next);
  }
  return {
    defaultValue: value,
    ref: field,
    onCompositionStart: () => { cancelPending(); composing.current = true; },
    onCompositionEnd: (event: React.CompositionEvent<FieldElement>) => {
      cancelPending();
      composing.current = false;
      publish(event.currentTarget.value);
    },
    onChange: (event: React.ChangeEvent<FieldElement>) => {
      const next = event.currentTarget.value;
      if (!composing.current && !(event.nativeEvent as InputEvent).isComposing) {
        cancelPending();
        // Keep rapid input responsive; serialize/autosave the graph after typing
        // pauses. Blur and composition end flush immediately before any action.
        pending.current = setTimeout(() => { pending.current = null; publish(next); }, 250);
      }
    },
    onBlur: (event: React.FocusEvent<FieldElement>) => {
      // Some input methods end composition by moving focus without emitting end.
      cancelPending();
      composing.current = false;
      publish(event.currentTarget.value);
    },
    onKeyDown: (event: React.KeyboardEvent<FieldElement>) => {
      if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation();
    },
  };
}

export function ImeInput({ value, onValueChange, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, ManagedEvents> & ValueProps) {
  return <input {...props} {...useImeText<HTMLInputElement>(value, onValueChange)} />;
}

export function ImeTextarea({ value, onValueChange, ...props }: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, ManagedEvents> & ValueProps) {
  return <textarea {...props} {...useImeText<HTMLTextAreaElement>(value, onValueChange)} />;
}
