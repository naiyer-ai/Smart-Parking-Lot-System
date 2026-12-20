function fail(status, message) {
  throw Object.assign(new Error(message), {status})
}

export function fee(start, end, rate) {
  const ms = end - start
  if (ms < 0) fail(503, 'Clock error')
  return BigInt(Math.max(1, Math.ceil(ms / 3600000))) * BigInt(rate)
}

export async function transaction(pool, operation) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const result = await operation(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    if (error.code === '23505') fail(409, 'Allocation conflict')
    throw error
  } finally {
    db.release()
  }
}

export async function enter(db, body) {
  const plate = typeof body?.plate === 'string' ? body.plate.trim().toUpperCase() : ''
  if (!/^[A-Z0-9]{1,20}$/.test(plate) || typeof body.kind !== 'string')
    fail(400, 'Invalid vehicle')
  const {kind} = body
  const [rate] = (await db.query('SELECT * FROM tariff WHERE kind=$1',[kind])).rows
  if (!rate) fail(400,'Unknown vehicle type')
  await db.query('INSERT INTO vehicle VALUES ($1,$2) ON CONFLICT DO NOTHING',[plate,kind])
  const [vehicle] = (await db.query('SELECT * FROM vehicle WHERE plate=$1 FOR UPDATE',[plate])).rows
  if (vehicle.kind !== kind) fail(409,'Vehicle type mismatch')
  if ((await db.query('SELECT 1 FROM ticket WHERE plate=$1 AND exited_at IS NULL',[plate])).rowCount)
    fail(409,'Already parked')

  const candidates = `SELECT * FROM spot s WHERE capacity >= $1
    AND NOT EXISTS (SELECT FROM ticket WHERE spot_id=s.id AND exited_at IS NULL)
    ORDER BY capacity,floor_no,id LIMIT 1`
  for (let i=0; i<4; i++) {
    const [spot] = (await db.query(candidates+' FOR UPDATE OF s SKIP LOCKED',[rate.min_size])).rows
    if (!spot) {
      if (!(await db.query(candidates,[rate.min_size])).rowCount) fail(409,'No compatible spot')
      await new Promise(resolve => setTimeout(resolve, 10*(i+1)))
      continue
    }
    const [ticket] = (await db.query(`INSERT INTO ticket(plate,spot_id,hourly_paise)
      VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING *`,[plate,spot.id,rate.hourly_paise])).rows
    if (ticket) return {...ticket,spot}
  }
  fail(503,'Busy, retry')
}

export async function leave(db,id) {
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) fail(400,'Invalid ticket ID')
  const [ticket] = (await db.query('SELECT * FROM ticket WHERE id=$1 FOR UPDATE',[id])).rows
  if (!ticket) fail(404,'Unknown ticket')
  if (ticket.exited_at) return ticket
  const end = (await db.query('SELECT clock_timestamp()::timestamptz(3) AS ts')).rows[0].ts
  const amount = fee(ticket.entered_at,end,ticket.hourly_paise)
  return (await db.query('UPDATE ticket SET exited_at=$2,fee_paise=$3 WHERE id=$1 RETURNING *',
    [id,end,amount.toString()])).rows[0]
}
