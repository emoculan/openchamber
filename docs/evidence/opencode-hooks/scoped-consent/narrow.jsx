import scene from './scene.jsx'

export default {
  ...scene,
  viewport: [390, 610],
  theme: 'light',
  steps: [
    { expect: 'details:not([open]) summary' }, { text: 'Salt okunur · studio/tools #17' },
    { click: 'summary' }, { expect: 'details[open] pre' }, { text: 'gh api graphql' },
    { click: 'button[aria-pressed]:last-child' }, { expect: 'button[aria-pressed=true]:last-child' },
  ],
}
