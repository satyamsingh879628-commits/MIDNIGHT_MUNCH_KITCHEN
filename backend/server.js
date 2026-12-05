'use strict';
const express=require('express'), helmet=require('helmet'), cors=require('cors');
const {rateLimit}=require('express-rate-limit');
const {Pool}=require('pg');
const {randomUUID,createHmac,timingSafeEqual}=require('node:crypto');
const app=express();
const env=process.env;
const required=['DATABASE_URL','RAZORPAY_KEY_ID','RAZORPAY_KEY_SECRET','RAZORPAY_WEBHOOK_SECRET'];
const ready=required.every(k=>Boolean(env[k])) && env.RAZORPAY_KEY_ID.startsWith('rzp_test_');
const db=env.DATABASE_URL?new Pool({connectionString:env.DATABASE_URL,max:4,connectionTimeoutMillis:10000}):null;
const prices=[0,20,45,30,45,50,39,49,49,79,79,109];
app.disable('x-powered-by');
app.set('trust proxy',1);
app.use(helmet());
app.use(cors({origin:env.FRONTEND_URL||'https://satyamsingh879628-commits.github.io',methods:['GET','POST']}));
app.get('/health/db',rateLimit({windowMs:60000,limit:10}),async(req,res)=>{
 res.set('Cache-Control','no-store');
 if(!db)return res.status(503).json({database:'not_configured'});
 try{await db.query('SELECT 1 FROM munch_orders LIMIT 1');return res.json({database:'connected',orders_table:'accessible'});}
 catch{return res.status(503).json({database:'check_failed'});}
});
app.get('/health',async(req,res)=>{if(!ready)return res.status(503).json({status:'configuration_required'});try{await db.query('SELECT 1 FROM munch_orders LIMIT 1');res.json({status:'ready',mode:'test'});}catch{res.status(503).json({status:'database_unavailable'});}});
function verify(raw,sig){if(typeof sig!=='string'||!/^[a-f0-9]{64}$/i.test(sig))return false;return timingSafeEqual(Buffer.from(sig,'hex'),createHmac('sha256',env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest());}
async function razor(path,body){const response=await fetch('https://api.razorpay.com/v1/'+path,{method:body?'POST':'GET',headers:{Authorization:'Basic '+Buffer.from(env.RAZORPAY_KEY_ID+':'+env.RAZORPAY_KEY_SECRET).toString('base64'),'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)});if(!response.ok)throw new Error('gateway_request_failed');return response.json();}
app.post('/webhooks/razorpay',express.raw({type:'application/json',limit:'128kb'}),async(req,res)=>{
 if(!ready)return res.sendStatus(503);
 if(!Buffer.isBuffer(req.body)||!verify(req.body,req.get('x-razorpay-signature')))return res.sendStatus(401);
 let event;try{event=JSON.parse(req.body.toString());}catch{return res.sendStatus(400);}
 if(event.event!=='qr_code.credited')return res.sendStatus(200);
 const qr=event.payload?.qr_code?.entity,p=event.payload?.payment?.entity;
 if(!qr?.id||!p?.id||p.status!=='captured'||p.currency!=='INR'||!Number.isSafeInteger(p.amount))return res.sendStatus(400);
 try{
 const result=await db.query("UPDATE munch_orders SET status='paid',payment_id=$1 WHERE qr_id=$2 AND amount=$3 AND status IN ('pending','expired') RETURNING id",[p.id,qr.id,p.amount]);
 if(!result.rowCount){const existing=await db.query('SELECT status,payment_id,amount FROM munch_orders WHERE qr_id=$1',[qr.id]);if(!existing.rowCount)return res.sendStatus(503);if(existing.rows[0].payment_id!==p.id||existing.rows[0].amount!==p.amount)return res.sendStatus(409);}
 return res.sendStatus(200);
 }catch{return res.sendStatus(503);}
});
app.use('/api',rateLimit({windowMs:60000,limit:30,standardHeaders:true,legacyHeaders:false}));
app.use('/api',express.json({limit:'8kb'}));
app.use('/api',(req,res,next)=>ready?next():res.status(503).json({error:'configuration_required'}));
app.post('/api/orders',rateLimit({windowMs:60000,limit:5}),async(req,res)=>{
 const items=req.body?.items;
 if(!Array.isArray(items)||items.length<1||items.length>11)return res.status(400).json({error:'invalid_items'});
 const seen=new Set();let amount=0;
 for(const i of items){if(!i||!Number.isInteger(i.id)||i.id<1||i.id>11||seen.has(i.id)||!Number.isInteger(i.quantity)||i.quantity<1||i.quantity>10)return res.status(400).json({error:'invalid_items'});seen.add(i.id);amount+=prices[i.id]*i.quantity*100;}
 const id=randomUUID(),expires=Math.floor(Date.now()/1000)+900;
 try{
 await db.query('INSERT INTO munch_orders(id,items,amount,expires_at) VALUES($1,$2,$3,to_timestamp($4))',[id,JSON.stringify(items.map(({id,quantity})=>({id,quantity}))),amount,expires]);
 const qr=await razor('payments/qr_codes',{type:'upi_qr',name:'Midnight Munch Kitchen',usage:'single_use',fixed_amount:true,payment_amount:amount,description:'Food order '+id,close_by:expires,notes:{order_id:id}});
 if(!qr.id||!qr.image_url)throw new Error('invalid_gateway_response');
 await db.query("UPDATE munch_orders SET qr_id=$1,qr_url=$2,status='pending' WHERE id=$3",[qr.id,qr.image_url,id]);
 res.status(201).json({id,amount,currency:'INR',qrUrl:qr.image_url,expiresAt:expires,mode:'test'});
 }catch{res.status(503).json({error:'order_creation_failed'});}
});
app.get('/api/orders/:id',async(req,res)=>{
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.id))return res.sendStatus(404);
 try{const r=await db.query("SELECT id,amount,status,expires_at FROM munch_orders WHERE id=$1",[req.params.id]);if(!r.rowCount)return res.sendStatus(404);const o=r.rows[0];res.set('Cache-Control','no-store').json({...o,status:o.status==='pending'&&new Date(o.expires_at)<new Date()?'expired':o.status,mode:'test'});}catch{res.sendStatus(503);}
});
app.use((err,req,res,next)=>res.status(err.status===413?413:400).json({error:'invalid_request'}));
app.listen(Number(env.PORT)||3000,'0.0.0.0',()=>console.log('Midnight Munch API started; test mode only'));
