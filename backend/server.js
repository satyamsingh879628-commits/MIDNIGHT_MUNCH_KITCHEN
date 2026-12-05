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
app.get('/webhooks/whatsapp',(req,res)=>{
 const token=env.WHATSAPP_VERIFY_TOKEN;
 if(!token||token.length<24)return res.sendStatus(503);
 const supplied=req.query['hub.verify_token'];
 if(req.query['hub.mode']!=='subscribe'||typeof supplied!=='string'||typeof req.query['hub.challenge']!=='string')return res.sendStatus(403);
 const digest=v=>createHmac('sha256',token).update(v).digest();
 if(!timingSafeEqual(digest(token),digest(supplied)))return res.sendStatus(403);
 res.type('text/plain').send(req.query['hub.challenge']);
});
app.post('/webhooks/whatsapp',express.raw({type:'application/json',limit:'256kb'}),(req,res)=>{
 if(!env.META_APP_SECRET)return res.sendStatus(503);
 const sig=req.get('x-hub-signature-256')||'';
 if(!Buffer.isBuffer(req.body)||!/^sha256=[a-f0-9]{64}$/i.test(sig))return res.sendStatus(401);
 const expected=createHmac('sha256',env.META_APP_SECRET).update(req.body).digest();
 if(!timingSafeEqual(expected,Buffer.from(sig.slice(7),'hex')))return res.sendStatus(401);
 try{const event=JSON.parse(req.body.toString());if(event.object!=='whatsapp_business_account')return res.sendStatus(400);}catch{return res.sendStatus(400);}
 // Acknowledge authenticated events; processing and persistence are not enabled yet.
 return res.sendStatus(200);
});
app.use('/api',rateLimit({windowMs:60000,limit:30,standardHeaders:true,legacyHeaders:false}));
app.use('/api',express.json({limit:'8kb'}));

const orderNames=['','Chai','Bun Makkhan','Egg Fry','Sandwich','Egg Sandwich','Plain Maggi','Veg Spicy Maggi','Veg Maggi','Fried Rice','Dal Chawal','Egg Curry'];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const states=['pending','confirmed','preparing','out_for_delivery','delivered','cancelled'];
app.post('/api/local-orders',rateLimit({windowMs:60000,limit:5}),async(req,res)=>{
 if(!db)return res.sendStatus(503);
 const b=req.body||{}, {id,items,name,phone,address,locationLink='',delivery,notes='',payment}=b;
 const valid=(v,min,max)=>typeof v==='string'&&v.trim().length>=min&&v.length<=max;
 if(!uuid.test(id||'')||!valid(name,1,100)||!valid(phone,10,10)||!/^[6-9][0-9]{9}$/.test(phone)||!valid(address,1,500)||!valid(notes,0,500)||!valid(locationLink,0,1000)||!['Home delivery','Pickup'].includes(delivery)||!['cod','upi'].includes(payment)||!Array.isArray(items)||items.length<1||items.length>11)return res.status(400).json({error:'invalid_order'});
 if(locationLink){try{const u=new URL(locationLink);if(!['https:','http:'].includes(u.protocol))throw Error();}catch{return res.status(400).json({error:'invalid_location'});}}
 let amount=0;const seen=new Set(),clean=[];
 for(const i of items){if(!i||!Number.isInteger(i.id)||i.id<1||i.id>11||seen.has(i.id)||!Number.isInteger(i.quantity)||i.quantity<1||i.quantity>10)return res.status(400).json({error:'invalid_items'});seen.add(i.id);amount+=prices[i.id]*i.quantity*100;clean.push({id:i.id,name:orderNames[i.id],quantity:i.quantity,price:prices[i.id]});}
 const details={name:name.trim(),phone,address:address.trim(),locationLink,delivery,notes,payment};
 try{const q=await db.query("INSERT INTO munch_local_orders(id,items,amount,details) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING RETURNING id,amount",[id,JSON.stringify(clean),amount,JSON.stringify(details)]);
 if(!q.rowCount){const old=await db.query('SELECT id,amount FROM munch_local_orders WHERE id=$1 AND items=$2::jsonb AND details=$3::jsonb',[id,JSON.stringify(clean),JSON.stringify(details)]);if(!old.rowCount)return res.sendStatus(409);}
 res.status(201).json({id,amount,status:'pending'});
 }catch{return res.status(503).json({error:'storage_unavailable'});}
});
app.get('/api/local-orders/:id/status',rateLimit({windowMs:60000,limit:15}),async(req,res)=>{
 res.set('Cache-Control','no-store');
 if(!uuid.test(req.params.id))return res.sendStatus(404);
 if(!db)return res.sendStatus(503);
 try{const q=await db.query('SELECT status,payment_status FROM munch_local_orders WHERE id=$1',[req.params.id]);if(!q.rowCount)return res.sendStatus(404);res.json(q.rows[0]);}catch{return res.sendStatus(503);}
});
const adminLimit=rateLimit({windowMs:60000,limit:20});
function admin(req,res,next){res.set('Cache-Control','no-store');const secret=env.ADMIN_PASSWORD;if(!secret||secret.length<24)return res.sendStatus(503);const supplied=req.get('Authorization')||'';const expected='Bearer '+secret;const digest=x=>createHmac('sha256',secret).update(x).digest();if(!timingSafeEqual(digest(supplied),digest(expected)))return res.sendStatus(401);if(!db)return res.sendStatus(503);next();}
app.get('/api/admin/orders',adminLimit,admin,async(req,res)=>{try{const q=await db.query('SELECT * FROM munch_local_orders ORDER BY created_at DESC LIMIT 200');res.json(q.rows);}catch{res.sendStatus(503);}});
app.post('/api/admin/orders/:id',adminLimit,admin,async(req,res)=>{const {status,paymentStatus}=req.body||{};if(!uuid.test(req.params.id)||!states.includes(status)||!['unverified','paid','unpaid'].includes(paymentStatus))return res.sendStatus(400);try{const q=await db.query('UPDATE munch_local_orders SET status=$1,payment_status=$2 WHERE id=$3 RETURNING id',[status,paymentStatus,req.params.id]);res.sendStatus(q.rowCount?200:404);}catch{res.sendStatus(503);}});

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
