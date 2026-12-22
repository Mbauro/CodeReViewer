import { useRef } from 'react';

/**
 * Vertical drag handle between two columns. `onDrag` receives the horizontal
 * movement in px since the drag started; double click resets.
 */
export function Splitter({ area, onDragStart, onDrag, onReset, title }: {
  /** Grid area, where the columns are named */
  area?: string;
  onDragStart: () => void;
  onDrag: (dx: number) => void;
  onReset: () => void;
  title: string;
}) {
  const startX = useRef<number | null>(null);
  return (
    <div
      className="splitter"
      style={area ? { gridArea: area } : undefined}
      role="separator"
      aria-orientation="vertical"
      title={title}
      onPointerDown={(e) => {
        e.preventDefault();
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        startX.current = e.clientX;
        onDragStart();
        document.body.classList.add('resizing');
      }}
      onPointerMove={(e) => {
        if (startX.current !== null) onDrag(e.clientX - startX.current);
      }}
      onPointerUp={(e) => {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
        startX.current = null;
        document.body.classList.remove('resizing');
      }}
      onDoubleClick={onReset}
    />
  );
}
