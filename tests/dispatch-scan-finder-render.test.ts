import { createElement, createRef } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Finder, finderWords } from '@/components/qc/CameraScan'

const finder = (props: { checking?: boolean; paused?: boolean; state?: 'starting' | 'ready' | 'steady' | 'remove' | 'paused' }) =>
  renderToString(createElement(Finder, { open: true, paused: props.paused ?? false, checking: props.checking, state: props.state ?? 'ready', error: '', info: '', video: createRef<HTMLVideoElement>(), toggle: () => {}, lens: null }))

describe('the scan viewfinder line (D191, screen draft)', () => {
  it('says to keep scanning while a scan is being checked, and ready otherwise', () => {
    expect(finder({ checking: true })).toContain('Checking. Keep scanning.')
    expect(finder({ checking: false })).toContain('Ready. Point at the tracking barcode.')
  })
  it('never hides the camera\'s own instruction or a pause behind it', () => {
    expect(finderWords('remove', false, true)).toBe('Take this parcel out of view, then scan the next.')
    expect(finderWords('steady', false, true)).toBe('Hold the barcode steady…')
    expect(finderWords('ready', true, true)).toBe('Scanning paused.')
  })
})
