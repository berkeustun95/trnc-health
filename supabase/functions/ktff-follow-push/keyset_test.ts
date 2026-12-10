import { assertEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { afterFilter } from './keyset.ts'

Deno.test('afterFilter: one key', () => {
  assertEquals(afterFilter({ id: 'abc' }, ['id']), 'id.gt.abc')
})
Deno.test('afterFilter: a composite key is strictly after, in key order', () => {
  assertEquals(afterFilter({ user_id: 'u', match_id: 5, kind: 'reminder' }, ['user_id', 'match_id', 'kind']),
    'user_id.gt.u,and(user_id.eq.u,match_id.gt.5),and(user_id.eq.u,match_id.eq.5,kind.gt.reminder)')
})
