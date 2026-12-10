"""Create clearly labelled defense logins. Credentials only in ignored mode-0600 artifacts.
No public community observations are fabricated. Re-run reuses the private account manifest.
"""
from pathlib import Path
import json, urllib.request, urllib.error, secrets, os
ROOT=Path(__file__).resolve().parents[1]
PRIVATE=ROOT/'artifacts/defense-private-2026-12-10';PRIVATE.mkdir(parents=True,exist_ok=True);PRIVATE.chmod(0o700)
def env(path):
 return dict((k.strip(),v.strip().strip('\"\'')) for l in path.read_text().splitlines() if '=' in l and not l.lstrip().startswith('#') for k,v in [l.split('=',1)])
e=env(ROOT/'etl/.env');url=e['SUPABASE_URL'];key=e['SUPABASE_SERVICE_ROLE_KEY']
def request(path,body=None,method='POST'):
 req=urllib.request.Request(url+path,data=json.dumps(body).encode() if body is not None else None,method=method,headers={'apikey':key,'Authorization':'Bearer '+key,'Content-Type':'application/json'})
 try:
  with urllib.request.urlopen(req,timeout=40) as r:return json.load(r)
 except urllib.error.HTTPError as ex:raise RuntimeError('Account preparation HTTP '+str(ex.code)) from None
p=PRIVATE/'accounts.json';accounts=json.loads(p.read_text()) if p.exists() else []
for code,label,role in [('owner','Private vehicle owner','user'),('operator','Small transport operator','user'),('collaborator','Vehicle collaborator','user'),('admin','Administrator','admin'),('developer','Developer','developer'),('verifier1','Independent verifier 1','user'),('verifier2','Independent verifier 2','user'),('verifier3','Independent verifier 3','user')]:
 if any(a['code']==code for a in accounts):continue
 email=f'gasta-defense-{code}-20261211@example.com';password='Gt!9'+secrets.token_urlsafe(20)
 user=request('/auth/v1/admin/users',{'email':email,'password':password,'email_confirm':True,'app_metadata':{'gasta_tester':True,'gasta_defense_demo':True},'user_metadata':{'full_name':'DEMO — '+label}})
 accounts.append({'code':code,'label':label,'role':role,'id':user['id'],'email':email,'password':password})
 fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600)
 with os.fdopen(fd,'w') as f:json.dump(accounts,f,indent=2)
print('Prepared',len(accounts),'dedicated demonstration accounts. Credentials saved privately; no passwords printed.')
