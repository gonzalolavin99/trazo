/** All user-facing strings (docs/PLAN.md §8.6): translations replace this module. */
export const t = {
  appName: 'trazo',
  tagline: 'A whiteboard that keeps working offline and merges without conflicts.',
  newBoard: 'New board',
  creatingBoard: 'Creating…',
  createFailed: 'Could not create the board. Is the server running?',
  boardLabel: 'Whiteboard canvas',
  loading: 'Opening the board…',
  status: {
    connecting: 'Connecting…',
    online: 'Online',
    syncing: (n: number) => `Syncing (${n} pending)`,
    offline: "You're offline — changes are saved on this device and will sync when you're back.",
  },
  errors: {
    BAD_TOKEN: 'This link is not valid any more. Ask for a new one.',
    BOARD_NOT_FOUND: 'This board does not exist or was deleted.',
    READ_ONLY: 'This is a view-only link.',
    UPGRADE_REQUIRED: 'A new version of trazo is available. Reload the page.',
    generic: 'Something went wrong. Your changes are kept on this device.',
  },
  missingToken: 'This link is missing its access key. Open the full link you were given.',
  share: { edit: 'Copy edit link', view: 'Copy view link', copied: 'Copied' },
  toolbar: 'Tools',
  tools: {
    select: 'Select',
    hand: 'Hand',
    rect: 'Rectangle',
    ellipse: 'Ellipse',
    line: 'Line',
    arrow: 'Arrow',
    pen: 'Pen',
    text: 'Text',
    sticky: 'Sticky note',
    frame: 'Frame',
  },
  frameLabel: 'Frame',
  editText: 'Edit text',
  presence: { typing: (name: string) => `${name} is typing…` },
  zoomReset: 'Reset zoom to 100%',
  undo: 'Undo',
  redo: 'Redo',
  undoSkipped: (n: number) =>
    n === 1
      ? 'One change was kept because someone else edited it after you.'
      : `${n} changes were kept because someone else edited them after you.`,
} as const;
