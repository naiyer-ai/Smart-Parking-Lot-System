import express from 'express'
import pg from 'pg'
import {enter,leave,transaction} from './parking.js'

const pool = new pg.Pool({connectionString:process.env.DATABASE_URL})
const app = express()
app.use(express.json())
const clients = new Set()
const counts = async () => (await pool.query('SELECT * FROM availability ORDER BY floor_no,capacity')).rows
let pending = Promise.resolve()
function broadcast() {
  pending = pending.then(async () => {
    if (!clients.size) return
    const message = 'data: '+JSON.stringify(await counts())+'\n\n'
    for (const client of clients) if (!client.write(message)) client.end()
  }).catch(console.error)
}
setInterval(broadcast,15000).unref()
app.get('/availability',async (req,res)=>res.json(await counts()))
app.get('/events',(req,res)=>{
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'})
  clients.add(res)
  res.on('close',()=>clients.delete(res))
  broadcast()
})
app.post('/tickets',async (req,res)=>{
  const result = await transaction(pool,db=>enter(db,req.body))
  broadcast()
  res.status(201).json(result)
})
app.post('/tickets/:id/exit',async (req,res)=>{
  const result = await transaction(pool,db=>leave(db,req.params.id))
  broadcast()
  res.json(result)
})
app.use((err,req,res,next)=>{
  if (!err.status) console.error(err)
  res.status(err.status || 500).json({error:err.type ? 'Invalid request' : err.status ? err.message : 'Internal error'})
})
app.listen(process.env.PORT || 3000,'127.0.0.1')
