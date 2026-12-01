// @ts-check
// Page ids are the lowercase file names of docs/*.md, CONTRIBUTING.md and SECURITY.md
// (see scripts/sync-docs.mjs).

/** @type {import('@docusaurus/plugin-content-docs').SidebarsConfig} */
const sidebars = {
  docs: [
    {
      type: 'category',
      label: 'Getting started',
      collapsible: false,
      items: [
        { type: 'doc', id: 'getting-started', label: 'Install' },
        { type: 'doc', id: 'configuration', label: 'Configuration' },
      ],
    },
    {
      type: 'category',
      label: 'User guide',
      collapsible: false,
      items: [
        { type: 'doc', id: 'library', label: 'Library and imports' },
        { type: 'doc', id: 'watching', label: 'Watching a demo' },
        { type: 'doc', id: 'notes-and-sharing', label: 'Notes and sharing' },
        { type: 'doc', id: 'account', label: 'Your account' },
      ],
    },
    {
      type: 'category',
      label: 'Operating',
      collapsible: false,
      items: [
        { type: 'doc', id: 'administration', label: 'Administration' },
        { type: 'doc', id: 'access-setup', label: 'Access and providers' },
        { type: 'doc', id: 'map-assets', label: 'Maps and assets' },
        { type: 'doc', id: 'security', label: 'Security policy' },
        { type: 'doc', id: 'status', label: 'Status and limitations' },
      ],
    },
    {
      type: 'category',
      label: 'Development',
      collapsible: false,
      items: [
        { type: 'doc', id: 'architecture', label: 'Architecture' },
        { type: 'doc', id: 'replay-metadata', label: 'Replay metadata' },
        { type: 'doc', id: 'viewer', label: 'Viewer internals' },
        { type: 'doc', id: 'ux', label: 'Interface contract' },
        { type: 'doc', id: 'account-security', label: 'Account security model' },
        { type: 'doc', id: 'contributing', label: 'Contributing' },
      ],
    },
  ],
};

export default sidebars;
