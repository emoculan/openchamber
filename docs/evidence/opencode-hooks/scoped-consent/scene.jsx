import React from 'react'
import { SyncRuntimeContext } from '@/sync/sync-runtime-context'
import { I18nContext } from '@/lib/i18n/react-context'
import { dict } from '@/lib/i18n/messages/tr'
import { formatTemplate } from '@/lib/i18n/format'

const fetch = window.fetch.bind(window)
window.fetch = (request, init) => {
  const url = new URL(request instanceof Request ? request.url : request, location.href)
  if (url.pathname === '/api/fs/home') return Promise.resolve(Response.json({ home: '/workspace', chatsRoot: '/workspace/chats' }))
  if (url.pathname === '/api/config/settings') return Promise.resolve(Response.json({}))
  return fetch(request, init)
}
const { FormCard } = await import('@/components/chat/FormCard')

const query = 'query { repository(owner:"studio", name:"tools") { pullRequest(number:17) { state headRefOid reviewThreads(last:100) { totalCount nodes { id isResolved isOutdated path line comments(last:5) { nodes { databaseId viewerDidAuthor url updatedAt body } } } } reviews(last:100) { totalCount nodes { state url body } } comments(last:100) { nodes { body } } } } }'
const target = `gh api graphql -f query='${query}' --jq '.data.repository.pullRequest | {newReviews:[.reviews.nodes[] | select(.updatedAt > "2026-12-27T00:00:00Z")]}' · /workspace/tools`
const form = {
  id: 'form-fixture', sessionID: 'session-fixture', title: 'Approval required',
  metadata: { kind: 'openchamber.hook-consent', tool: 'shell', target,
    reason: 'Explicit approval required for this repository operation.',
    purpose: 'Yanıt bekleyen inceleme yorumlarını bulmak.',
    readScope: { kind: 'pull-request', target: 'studio/tools', number: 17 } },
  fields: [{ type: 'string', key: 'approval', required: true, custom: false,
    title: 'Allow shell?', description: target,
    options: [{ value: 'no', label: 'Reject' }, { value: 'onaylıyorum', label: 'Allow once' },
      { value: 'session-read', label: 'Allow pull request reads in studio/tools for this session' }] }],
}
const turkish = {
  locale: 'tr', direction: 'ltr', locales: ['tr'], setLocale() {}, label: value => value,
  t: (key, params) => formatTemplate(dict[key], params),
}
const runtime = { childStores: { children: new Map(), subscribeAllSelected: () => () => {} } }

function Card() {
  return <I18nContext.Provider value={turkish}>
    <SyncRuntimeContext.Provider value={runtime}>
      <div style={{ padding: 16 }}><FormCard form={form} inChat directory="/workspace/tools" /></div>
    </SyncRuntimeContext.Provider>
  </I18nContext.Provider>
}

export default {
  Component: Card,
  viewport: [720, 440],
  theme: 'dark',
  steps: [
    { expect: 'details:not([open]) summary' }, { text: 'Salt okunur · studio/tools #17' },
    { key: 'Tab' }, { key: 'Tab' }, { key: 'Tab' }, { expect: 'summary:focus' },
    { click: 'summary' }, { expect: 'details[open] pre' }, { text: 'gh api graphql' },
  ],
}
