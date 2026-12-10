import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchRiderDemographics } from './fetchZPdata.ts'

test('ZwiftRacing demographics distinguish empty matches from configuration and request failures', async (t) => {
  const previousKey = process.env.ZR_AUTH_KEY
  t.after(() => {
    if (previousKey === undefined) delete process.env.ZR_AUTH_KEY
    else process.env.ZR_AUTH_KEY = previousKey
  })

  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json([]))
  delete process.env.ZR_AUTH_KEY
  assert.deepEqual(await fetchRiderDemographics([123]), {
    riders: new Map(),
    requested: 0,
    error: 'ZwiftRacing API key is missing (ZR_AUTH_KEY).',
  })
  assert.equal(fetch.mock.callCount(), 0)

  process.env.ZR_AUTH_KEY = 'test-key'
  assert.deepEqual(await fetchRiderDemographics([123]), { riders: new Map(), requested: 1, error: null })

  fetch.mock.mockImplementationOnce(async () => Response.json([{ riderId: 123, age: '30+', gender: 'F' }]))
  const { riders, error } = await fetchRiderDemographics([123, 456])
  assert.equal(error, null)
  assert.equal(riders.size, 1)
  assert.equal(riders.get(123)?.age, '30+')
  assert.equal(riders.get(123)?.gender, 'F')

  const failures = [
    [() => Response.json({ message: 'Unauthorized' }, { status: 401 }), 'ZwiftRacing rejected the API key.'],
    [() => Response.json({ riders: [] }), 'ZwiftRacing returned an unexpected rider response.'],
    [() => new Response('<html>'), 'ZwiftRacing returned an unexpected rider response.'],
    [() => { throw new DOMException('timeout', 'TimeoutError') }, 'ZwiftRacing request timed out.'],
  ] as const
  for (const [response, error] of failures) {
    fetch.mock.mockImplementationOnce(async () => response())
    assert.deepEqual(await fetchRiderDemographics([123]), { riders: new Map(), requested: 1, error })
  }
})
