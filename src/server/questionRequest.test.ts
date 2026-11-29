import { expect, it } from 'vitest'

import { questionRequest } from './methods'

it('carries an application tool\'s question with its labelled choices and nothing only ask_user may set', () => {
  expect(questionRequest({
    question: 'Allow the agent to use this Mac?',
    summary: ' Computer access ',
    options: [{ label: 'Allow all apps for this chat', recommended: true, sketch: { kind: 'x' } }, { label: "Don't allow", description: 'It stops' }],
    userOnly: true,
    uiSketch: true
  })).toEqual({
    question: 'Allow the agent to use this Mac?',
    summary: 'Computer access',
    options: [{ label: 'Allow all apps for this chat', recommended: true }, { label: "Don't allow", description: 'It stops' }],
    multiSelect: false,
    allowText: false,
    userOnly: true
  })
  expect(() => questionRequest({ question: 'Which?', options: [{ description: 'no label' }] })).toThrow(/label/)
  expect(() => questionRequest({ question: 'Which?' })).toThrow(/options/)
})
