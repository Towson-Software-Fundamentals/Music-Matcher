import { describe, expect, it } from 'vitest'
import { withNames } from '../src/features/insights/panel'

describe('AI text names', () => {
  const names = { a: 'Billy', b: 'Demo: Afrobeats & Amapiano' }
  it('swaps Person A and Person B, including possessives, everywhere', () => {
    expect(withNames('Person A and Person B share amapiano; Person B’s picks lean Afropop, Person A’s lean techno.', names))
      .toBe('Billy and Demo: Afrobeats & Amapiano share amapiano; Demo: Afrobeats & Amapiano’s picks lean Afropop, Billy’s lean techno.')
  })
  it('leaves other text alone and treats names literally', () => {
    expect(withNames('Person Alpha, PersonA and person a stay.', names)).toBe('Person Alpha, PersonA and person a stay.')
    expect(withNames('Person A', { a: '$& $1 cash', b: 'x' })).toBe('$& $1 cash')
  })
})
