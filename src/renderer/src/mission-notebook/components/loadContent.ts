export const loadedContent: {
  Editor?: typeof import('./Editor').Editor;
  PageView?: typeof import('./PageView').PageView;
  Database?: typeof import('./Database').Database;
} = {};

let editorPromise: Promise<{ default: typeof import('./Editor').Editor }> | undefined;
let pageViewPromise: Promise<{ default: typeof import('./PageView').PageView }> | undefined;
let databasePromise: Promise<{ default: typeof import('./Database').Database }> | undefined;

export const loadEditor = () =>
  (editorPromise ||= import('./Editor')
    .then((module) => {
      loadedContent.Editor = module.Editor;
      return { default: module.Editor };
    })
    .catch((err) => {
      editorPromise = undefined;
      throw err;
    }));

export const loadPageView = () =>
  (pageViewPromise ||= import('./PageView')
    .then((module) => {
      loadedContent.PageView = module.PageView;
      return { default: module.PageView };
    })
    .catch((err) => {
      pageViewPromise = undefined;
      throw err;
    }));

export const loadDatabase = () =>
  (databasePromise ||= import('./Database')
    .then((module) => {
      loadedContent.Database = module.Database;
      return { default: module.Database };
    })
    .catch((err) => {
      databasePromise = undefined;
      throw err;
    }));

/** Start all requests together. React.lazy still owns loading/error display. */
export function preloadNativePage() {
  void loadPageView().catch(() => {});
  void loadEditor().catch(() => {});
  void loadDatabase().catch(() => {});
  void import('../store').then(({ ensureCommands }) => ensureCommands()).catch(() => {});
}
