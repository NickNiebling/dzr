import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clubRoleCoverage } from './clubRoleCoverage.ts'

const paid = (userId: string, coversYears: number[], status = 'succeeded') => ({ userId, coversYears, status })
const member = (id: string, club = true) => ({ id, name: `Rider ${id}`, roleIds: club ? ['club'] : [] })

test('sorts club role holders by whether they paid for the current year', () => {
  const result = clubRoleCoverage([
    paid('current', [2026]),
    paid('both', [2026, 2027]),
    paid('future', [2027]),
    paid('lapsed', [2025]),
    paid('abandoned', [2026], 'initiated'),
    { userId: 'legacy', coversYears: [], coveredThroughYear: 2026, status: 'Succeeded' },
    paid('no-role', [2026]),
    paid('left-server', [2026]),
  ], [
    member('current'), member('both'), member('future'), member('lapsed'),
    member('abandoned'), member('legacy'), member('no-role', false), member('guest', false),
  ], 'club', 2026)

  assert.equal(result.roleHolders, 6)
  assert.deepEqual(result.withoutCurrentYear.futureOnly.map(row => row.discordId), ['future'])
  assert.deepEqual(result.withoutCurrentYear.lapsed.map(row => row.discordId), ['lapsed'])
  assert.deepEqual(result.withoutCurrentYear.neverPaid.map(row => row.discordId), ['abandoned'])
  assert.deepEqual(result.paidWithoutRole, [{ discordId: 'no-role', name: 'Rider no-role', coveredYears: [2026] }])
})
