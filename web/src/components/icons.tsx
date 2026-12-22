const PATHS = {
  live: 'M3 12h4l3-8 4 16 3-8h4',
  plan: 'M4 20l1-5L16 4l4 4L9 19zM13.5 6.5l4 4',
  review: 'M4 5h16v12H9l-5 4zM8.5 11l2.5 2.5 4.5-5',
  terminal: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM7 9l3 3-3 3M13 15h4',
  search: 'M17.5 11a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0zM16 16l5 5',
  back: 'M20 12H5M11 6l-6 6 6 6',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  link: 'M9 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM21 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM9 12h6',
  function: 'M9 5c-3 0-1 7-5 7 4 0 2 7 5 7M15 5c3 0 1 7 5 7-4 0-2 7-5 7',
  select: 'M6 3l12 9-6 1-3 6z',
  rename: 'M4 19h16M6 15l1-4 8-8 3 3-8 8z',
  spark: 'M12 3c1 6 3 8 9 9-6 1-8 3-9 9-1-6-3-8-9-9 6-1 8-3 9-9z',
  check: 'M5 12.5l4.500 4.500L19 7.500',
  down: 'M7 10l5 5 5-5',
  tune: 'M4 7h9M17 7h3M4 17h3M11 17h9M17 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM11 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  pullRequest: 'M8.500 5a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0zM8.500 19a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0zM20.500 19a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0zM6 7.500v9M18 16.500V9a3 3 0 0 0-3-3h-4',
  map: 'M4 6a2 2 0 1 0 4 0 2 2 0 0 0-4 0zM16 6a2 2 0 1 0 4 0 2 2 0 0 0-4 0zM16 18a2 2 0 1 0 4 0 2 2 0 0 0-4 0zM8 6h8M7 7.500l9.500 9',
  panel: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM15 4v16',
  dockBottom: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM3 14h18',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24">
      <path d={PATHS[name]} />
    </svg>
  );
}
