import { createElement, createRef } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Finder, finderWords } from '@/components/qc/CameraScan'

const finder = (props: { checking?: boolean; paused?: boolean; state?: 'starting' | 'ready' | 'steady' | 'read' | 'paused' }) =>
  renderToString(createElement(Finder, { open: true, paused: props.paused ?? false, checking: props.checking, state: props.state ?? 'ready', error: '', info: '', video: createRef<HTMLVideoElement>(), toggle: () => {}, lens: null }))

describe('the scan viewfinder line (D191, screen draft)', () => {
  it('says to keep scanning while a scan is being checked, and ready otherwise', () => {
    expect(finder({ checking: true })).toContain('Checking. Keep scanning.')
    expect(finder({ checking: false })).toContain('Ready. Point at the tracking barcode.')
  })
  it('after a read says to go on to the next parcel, never to take the parcel out of view', () => {
    expect(finderWords('read', false, false)).toBe('Read. Next parcel.')
    expect(finderWords('read', false, true)).toBe('Checking. Keep scanning.')
    expect(finder({ state: 'read' })).not.toContain('out of view')
  })
  it('never hides the camera\'s own instruction or a pause behind it', () => {
    expect(finderWords('steady', false, true)).toBe('Hold the barcode steady…')
    expect(finderWords('ready', true, true)).toBe('Scanning paused.')
  })
})
