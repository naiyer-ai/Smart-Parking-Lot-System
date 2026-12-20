import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import pg from 'pg'
import {enter,leave,transaction,fee} from './parking.js'

test('minimum, boundary, rounding and invalid duration',()=>{
  assert.equal(fee(0,0,1000),1000n)
  assert.equal(fee(0,3600000,2000),2000n)
  assert.equal(fee(0,3600001,5000),10000n)
  assert.throws(()=>fee(1,0,1000))
})

test('parallel gates and availability',{skip:!process.env.TEST_DATABASE_URL},async ()=>{
  const schema = 'parking_test_'+Date.now()
  const pool = new pg.Pool({connectionString:process.env.TEST_DATABASE_URL,options:'-c search_path='+schema})
  try {
    await pool.query('CREATE SCHEMA '+schema)
    for (const file of ['schema.sql','demo.sql']) await pool.query(readFileSync(file,'utf8'))
    const park = (plate,kind='CAR')=>transaction(pool,db=>enter(db,{plate,kind}))
    const results = await Promise.allSettled(Array.from({length:10},(_,i)=>park('B'+i,'BUS')))
    const wins = results.filter(r=>r.status==='fulfilled')
    assert.equal(wins.length,1)
    for (const r of results.filter(r=>r.reason)) assert.equal(r.reason.status,409)
    const exit = ()=>transaction(pool,db=>leave(db,wins[0].value.id))
    const receipts = await Promise.all([exit(),exit()])
    assert.deepEqual(receipts[0],receipts[1])
    assert.equal(receipts[0].fee_paise,'5000')
    const cars = await Promise.allSettled([park('a'),park('A')])
    assert.equal(cars.filter(r=>r.value).length,1)
    assert.equal((await park('C')).spot.capacity,2)
    assert.equal((await park('D')).spot.capacity,3)
    assert.equal((await pool.query('SELECT sum(free) FROM availability')).rows[0].sum,'1')
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE')
    await pool.end()
  }
})
