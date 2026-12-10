"""Final engineering checks using dedicated demo accounts; never emits credentials.
Writes are confined to the explicitly labelled demo records. No community prices are fabricated.
"""
from pathlib import Path
import json,urllib.request,urllib.error,urllib.parse,time,datetime,uuid
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'reports/final-regression-2026-12-10';PRIVATE=ROOT/'artifacts/defense-private-2026-12-10'
def env(path):return dict((k.strip(),v.strip().strip('\"\'')) for l in path.read_text().splitlines() if '=' in l and not l.lstrip().startswith('#') for k,v in [l.split('=',1)])
e=env(ROOT/'mobile/.env');URL=e['EXPO_PUBLIC_SUPABASE_URL'];KEY=e['EXPO_PUBLIC_SUPABASE_ANON_KEY'];accounts={r['code']:r for r in json.loads((PRIVATE/'accounts.json').read_text())};ids=json.loads((PRIVATE/'record-ids.json').read_text());tokens={};results=[]
def request(path,body=None,method=None,token=None):
 req=urllib.request.Request(URL+path,data=json.dumps(body).encode() if body is not None else None,method=method or ('POST' if body is not None else 'GET'),headers={'apikey':KEY,'Authorization':'Bearer '+(token or KEY),'Content-Type':'application/json','Prefer':'return=representation'})
 try:
  with urllib.request.urlopen(req,timeout=40) as r:
   raw=r.read();return r.status,json.loads(raw) if raw else None
 except urllib.error.HTTPError as ex:
  try:d=json.load(ex)
  except Exception:d={}
  return ex.code,d

def check(name,fn):
 start=time.monotonic()
 try:detail=fn();r={'test':name,'status':'PASS','detail':detail}
 except Exception as ex:r={'test':name,'status':'FAIL','detail':str(ex)[:300]}
 r['seconds']=round(time.monotonic()-start,3);results.append(r);(OUT/'live-regression.json').write_text(json.dumps(results,indent=2));print(r['status'],name,flush=True)
def expect(ok,message):
 if not ok:raise AssertionError(message)
def rest(code,table,params='',body=None,method=None):return request('/rest/v1/'+table+params,body,method,tokens[code])
def rpc(code,name,body):return rest(code,'rpc/'+name,body=body)
for code,a in accounts.items():
 def login(code=code,a=a):
  status,data=request('/auth/v1/token?grant_type=password',{'email':a['email'],'password':a['password']});expect(status==200 and data.get('access_token'),'Email/password authentication failed HTTP '+str(status));tokens[code]=data['access_token'];return 'Dedicated demo account authenticated'
 check('AUTH-'+code,login)
# Session kept private for browser tests; never included in public evidence.
fd=PRIVATE/'sessions.json';fd.write_text(json.dumps(tokens));fd.chmod(0o600)
def bad_login():
 s,d=request('/auth/v1/token?grant_type=password',{'email':accounts['owner']['email'],'password':'DeliberatelyInvalidPassword!123'});expect(s==400,'Invalid password was not rejected');return 'Invalid password rejected'
check('AUTH-invalid-password',bad_login)
def public_access():
 s,d=request('/rest/v1/trip_records?select=id');expect(s in [401,403] or (s==200 and d==[]),'Unauthenticated trip data exposed');return 'No anonymous private trip history'
check('AUTH-anonymous-private-history',public_access)
def cleanup_training_probes():
 params='?'+urllib.parse.urlencode({'select':'id','vehicle_id':'eq.'+ids['van'],'notes':'like.DEMO REGRESSION*','voided_at':'is.null'})
 status,rows=rest('operator','vehicle_refills',params);expect(status==200,'Cannot inspect private regression refills')
 for row in rows:
  status,data=rpc('operator','void_vehicle_refill',{'p_refill_id':row['id']});expect(status==200,'Cannot void prior regression refill')
 return 'Only dedicated private regression refills voided through the app RPC'
check('REFILL-cleanup-prior-training-probes',cleanup_training_probes)
for code,actual,estimate in [('owner',1000,100),('operator',1400,0),('collaborator',600,0)]:
 for period,args,name in [('monthly',{'p_year':2026,'p_month':12},'monthly_budget_analytics'),('weekly',{'p_week_start':'2026-12-07'},'weekly_budget_analytics')]:
  def budget(code=code,args=args,name=name,actual=actual,estimate=estimate):
   s,rows=rpc(code,name,args);expect(s==200,'Budget RPC HTTP '+str(s));row=next(r for r in rows if r['row_kind']=='total');expect(float(row['actual_spend'])==actual,'Incorrect accepted-refill actual spending');expect(float(row['estimated_trip_cost'])==estimate,'Alternatives overcounted or selected estimate wrong');return {'actual':actual,'estimate':estimate,'separate':True}
  check('BUDGET-'+code+'-'+period,budget)
def rls():
 s,rows=rest('owner','trip_records','?select=id&user_id=eq.'+accounts['operator']['id']);expect(s==200 and rows==[],'Other user history exposed');s,rows=rest('verifier3','vehicles','?select=id&id=eq.'+ids['sedan']);expect(s==200 and rows==[],'Unshared vehicle exposed');return 'Unrelated private history and vehicles hidden'
check('SHARING-private-reads',rls)
def viewer_write():
 s,rows=rest('owner','vehicles','?id=eq.'+ids['van'],{'nickname':'UNAUTHORIZED'},'PATCH');expect(s in [401,403] or (s==200 and rows==[]),'Viewer modified vehicle');return 'Viewer vehicle edits blocked'
check('SHARING-viewer-write-denied',viewer_write)
def role_edit():
 s,d=rest('owner','profiles','?id=eq.'+accounts['owner']['id'],{'role':'admin'},'PATCH');expect(s in [400,401,403],'Self escalation was not denied');return 'User cannot grant admin role'
check('ADMIN-self-escalation-denied',role_edit)
for code in ['owner','developer','admin']:
 def admin(code=code):
  s,d=rpc(code,'get_admin_users_and_vehicles',{});
  if code=='admin':expect(s==200 and isinstance(d,(dict,list)),'Admin listing failed')
  else:expect(s in [400,401,403] or d==[],'Non-admin obtained user administration data')
  return 'Admin-only authorization checked; personal listing omitted from evidence'
 check('ADMIN-list-'+code,admin)
for code in ['owner','developer','admin']:
 def etl(code=code):
  s,d=rest(code,'doe_etl_runs','?select=id&limit=1');
  if code=='owner':expect(s in [401,403] or d==[],'Ordinary user read ETL history')
  else:expect(s==200 and isinstance(d,list),'ETL history unavailable HTTP '+str(s))
  return 'ETL history role boundary checked; workflows were not triggered'
 check('ETL-access-'+code,etl)
for table in ['region_bulletin_weeks','fuel_prices','fuel_stations','community_fuel_reports','fuel_news_events']:
 def read(table=table):
  s,d=rest('owner',table,'?select=*&limit=1');expect(s==200 and isinstance(d,list),'Read failed HTTP '+str(s));return {'readable':True,'hasData':bool(d)}
 check('DATA-'+table,read)
for function,payload in [('google-geocode',{'query':'Naga City, Camarines Sur, Philippines'}),('google-places-autocomplete',{'query':'Pili Camarines Sur','latitude':13.6218,'longitude':123.1948}),('google-directions',{'origin':'13.6218,123.1948','destination':'13.5833,123.2833'}),('google-places-autocomplete',{'stationBrand':'petron','latitude':13.6218,'longitude':123.1948})]:
 def google(function=function,payload=payload):
  s,d=request('/functions/v1/'+function,payload,token=tokens['owner']);expect(s==200,'Provider request failed HTTP '+str(s)+' '+str(d.get('error',{}).get('code','')));return {'http':s,'responseKeys':list(d),'providerResponse':True}
 check('MAPS-'+function+('-stations' if 'stationBrand' in payload else ''),google)
def missing_query():
 s,d=request('/functions/v1/google-directions',{},token=tokens['owner']);expect(s==400,'Invalid route input not rejected');return 'Missing endpoints rejected'
check('MAPS-missing-route',missing_query)
def anon_maps():
 s,d=request('/functions/v1/google-directions',{'origin':'Naga','destination':'Pili'});expect(s==401,'Anonymous maps lookup not rejected');return 'Unauthorized caller denied'
check('MAPS-unauthorized',anon_maps)
# A private training refill exercises the real RPC workflow, then is voided.
def refill_workflow():
 rid=str(uuid.uuid4());operator=accounts['operator']['id'];collaborator=accounts['collaborator']['id']
 s,rows=rest('operator','vehicle_refills',body={'id':rid,'vehicle_id':ids['van'],'total_amount':1000,'price_per_liter':64,'liters':15.63,'logged_by':operator,'paid_by':operator,'occurred_at':'2026-12-10T04:00:00Z','notes':'DEMO REGRESSION — training refill; void after checks'})
 expect(s==201,'Demo refill create failed HTTP '+str(s))
 try:
  body={'p_refill_id':rid,'p_allocations':[{'user_id':collaborator,'amount':200},{'user_id':operator,'amount':800}]}
  s,rows=rpc('operator','save_refill_split',body);expect(s==200,'Split save failed HTTP '+str(s))
  share=next(r for r in rows if r['user_id']==collaborator);expect(share['status']=='pending','Collaborator share not pending')
  s,d=rpc('collaborator','respond_to_refill_allocation',{'p_allocation_id':share['id'],'p_accept':False,'p_note':'DEMO rejection test'});expect(s==200,'Rejection failed')
  s,rows=rpc('operator','save_refill_split',body);expect(s==200,'Split retry failed');share=next(r for r in rows if r['user_id']==collaborator)
  s,d=rpc('operator','cancel_refill_allocation',{'p_allocation_id':share['id']});expect(s==200,'Pending cancellation failed')
  s,rows=rpc('operator','save_refill_split',body);expect(s==200,'Split reset failed');share=next(r for r in rows if r['user_id']==collaborator)
  s,d=rpc('collaborator','respond_to_refill_allocation',{'p_allocation_id':share['id'],'p_accept':True,'p_note':'DEMO acceptance test'});expect(s==200,'Acceptance failed')
  s,rows=rpc('collaborator','weekly_budget_analytics',{'p_week_start':'2026-12-07'});expect(float(next(r for r in rows if r['row_kind']=='total')['actual_spend'])==800,'Accepted share missing from weekly budget')
 finally:
  s,d=rpc('operator','void_vehicle_refill',{'p_refill_id':rid});expect(s==200,'Demo regression refill could not be voided')
 s,rows=rpc('collaborator','weekly_budget_analytics',{'p_week_start':'2026-12-07'});expect(float(next(r for r in rows if r['row_kind']=='total')['actual_spend'])==600,'Voided refill still contributes to actual spending')
 return 'Real refill creation, split, rejection, cancellation, acceptance and void; weekly actual returns to PHP600'
check('REFILL-live-responsibility-workflow',refill_workflow)
def admin_update_demo():
 target=accounts['verifier3'];body={'target_user_id':target['id'],'new_full_name':'DEMO — Independent verifier 3','new_role':'user'}
 status,data=rpc('owner','admin_update_profile',body);expect(status in [400,401,403],'Ordinary user edited another profile')
 status,data=rpc('admin','admin_update_profile',body);expect(status in [200,204],'Admin could not update a demo profile')
 status,data=rpc('admin','admin_get_user_vehicles',{'target_user_id':accounts['owner']['id']});expect(status==200 and len(data)==2,'Admin demo vehicle listing failed')
 return 'Admin update/read succeeded on dedicated demo data; ordinary user update denied'
check('ADMIN-live-demo-profile-management',admin_update_demo)
def auth_settings():
 status,data=request('/auth/v1/settings');expect(status==200,'Authentication settings unavailable');expect(data.get('external',{}).get('google') is True,'Google provider is disabled');expect(data.get('external',{}).get('email') is True,'Email provider is disabled')
 return 'Email and Google providers enabled; interactive Google consent and email delivery still require manual tests'
check('AUTH-provider-configuration',auth_settings)
print('Completed',len(results),'checks; failures',sum(r['status']=='FAIL' for r in results))
