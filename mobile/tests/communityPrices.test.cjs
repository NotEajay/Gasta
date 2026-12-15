const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {harness,find}=require('./componentHarness.cjs');
const fuelColors={};require('node:vm').runInNewContext(require('../node_modules/typescript').transpileModule(require('node:fs').readFileSync(path.resolve(__dirname,'../constants/fuelTypeColors.ts'),'utf8'),{compilerOptions:{module:require('../node_modules/typescript').ModuleKind.CommonJS}}).outputText,{exports:fuelColors});
const theme={'@/constants/fuelTypeColors':fuelColors,'@/constants/Theme':{GasTaColors:{},colors:{},palette:{},radii:{},spacing:{}}};
const text=n=>Array.isArray(n)?n.map(text).join(' '):typeof n==='string'?n:n&&typeof n==='object'?text(n.props?.children):'';
const button=(h,label)=>find(h.tree,n=>n.type==='Pressable'&&text(n).trim()===label);
function screen({failConfirm=false,failDelete=false,status='pending'}={}){
 let own=[{id:'own',reported_by:'me',status:'pending',reported_price:70,station:{name:'My station'}}];
 const other={id:'other',reported_by:'someone',status:'pending',station:{name:'Other station'}};
 let confirms=0,deletes=0; const votes=[]; const periods=[];const user={id:'me'};
 const h=harness(path.resolve(__dirname,'../app/(tabs)/prices/community.tsx'),{...theme,
 'expo-router':{useRouter:()=>({push(){},back(){}}),useLocalSearchParams:()=>({})},
 '@/context/AuthProvider':{useAuth:()=>({user,loading:false})},
 '@/lib/supabase':{isSupabaseConfigured:true},
 '@/lib/format':{formatCurrency:n=>`₱${n}`},
 '@/constants/communityReports':{VERIFY_CONFIRMATIONS_REQUIRED:3},
 '@/lib/services/communityReports':{
 fetchCommunityReports:async(_,args)=>{periods.push(args.recency);return[]},fetchPendingReports:async()=>[other],fetchMyCommunityReports:async()=>own,
 isExpiredCommunityReport:()=>false,communityReportMatchesRecency:()=>true,canDeleteCommunityReport:s=>s==='pending',
 setPriceVote:async(id,value)=>{if(failConfirm)throw Error('private postgres');votes.push(value);other.my_price_vote=value;other.confirmation_count=value===1?1:0;other.dispute_count=value===-1?1:0},
 deleteCommunityReport:async()=>{deletes++;if(failDelete)throw Error('private postgres');own=[]},
 }});
 return{h,votes,periods,get confirms(){return confirms},get deletes(){return deletes}};
}
test('community periods and global selector remain available',async()=>{
 const env=screen();await env.h.flush({});
 for(const label of ['Last 7 Days','Last 30 Days','Past']){button(env.h,label).props.onPress();await env.h.flush()}
 assert.deepEqual(env.periods,['recent','7days','30days','past']);
 find(env.h.tree,n=>n.props?.accessibilityLabel==='Report a price').props.onPress();await env.h.flush();
 assert.equal(find(env.h.tree,n=>n.props?.open!==undefined).props.open,true);
});
test('delete requires confirmation; cancel leaves own report intact; confirmed delete refreshes',async()=>{
 const env=screen();await env.h.flush({});button(env.h,'My reports').props.onPress();await env.h.flush();button(env.h,'Delete report').props.onPress();await env.h.flush();
 assert.equal(env.deletes,0);assert(text(env.h.tree).includes('Delete price report?'));
 button(env.h,'Cancel').props.onPress();await env.h.flush();assert.equal(env.deletes,0);assert(button(env.h,'Delete report'));
 button(env.h,'Delete report').props.onPress();await env.h.flush();await button(env.h,'Delete').props.onPress();await env.h.flush();
 assert.equal(env.deletes,1);assert(text(env.h.tree).includes('Report deleted'));assert(!button(env.h,'Delete report'));
});
test('delete failure is friendly and preserves report',async()=>{
 const env=screen({failDelete:true});await env.h.flush({});button(env.h,'My reports').props.onPress();await env.h.flush();button(env.h,'Delete report').props.onPress();await env.h.flush();await button(env.h,'Delete').props.onPress();await env.h.flush();
 assert(text(env.h.tree).includes("Couldn't delete report"));assert(!text(env.h.tree).includes('private postgres'));assert(button(env.h,'Delete report'));
});
const arrow=(h,up)=>find(h.tree,n=>n.props?.accessibilityLabel===(up?'Upvote accurate price':'Downvote inaccurate price'));
test('select, switch and undo the highlighted arrow',async()=>{
 const env=screen();await env.h.flush({});button(env.h,'Confirm').props.onPress();await env.h.flush();
 for(const up of [true,false,false]){arrow(env.h,up).props.onPress();await env.h.flush();}
 assert.deepEqual(env.votes,[1,-1,0]);assert.equal(arrow(env.h,false).props.accessibilityState.selected,false);
});
test('vote failure exposes no technical error',async()=>{
 const env=screen({failConfirm:true});await env.h.flush({});button(env.h,'Confirm').props.onPress();await env.h.flush();
 arrow(env.h,true).props.onPress();await env.h.flush();assert(text(env.h.tree).includes("Couldn't save vote"));assert(!text(env.h.tree).includes('private postgres'));
});
for(const platform of ['ios','android'])test(`${platform} general report opens the map selector after native dismissal`,async()=>{
 const company={id:'sea',name:'SEAOIL',slug:'seaoil'};
 const h=harness(path.resolve(__dirname,'../components/GeneralReportFlow.tsx'),{...theme,
 '@/lib/services/communityReports':{fetchOilCompanies:async()=>[company]},
 '@/lib/services/location':{getCachedLocation:()=>({latitude:13.6,longitude:123.2}),regionFromCoordinates:()=> 'SOUTH_LUZON'},
 },platform);
 await h.flush({open:true,onClose(){}});find(h.tree,n=>n.props?.accessibilityLabel==='Choose SEAOIL').props.onPress();await h.flush();
 assert.equal(find(h.tree,n=>n.type==='Modal').props.visible,false);
 assert.equal(find(h.tree,n=>n.props&&'context' in n.props).props.context,null);
 if(platform==='ios')find(h.tree,n=>n.type==='Modal').props.onDismiss();else h.frame();await h.flush();
 const context=find(h.tree,n=>n.props&&'context' in n.props).props.context;
 assert.equal(context.region,'SOUTH_LUZON');assert.equal(context.source,'community-general');assert.equal(context.slug,'seaoil');
});
for(const [status,historical,label,up=2,down=0,held=0] of [['verified',false,'Verified'],['verified',true,'Verified · Historical'],['needs_review',false,'Needs review'],['rejected',false,'Rejected'],['pending',false,'Needs confirmation'],['needs_review',false,'Disputed',5,5],['needs_review',false,'Flagged',0,0,5]])test(`card displays ${label} without inventing address`,async()=>{
 const h=harness(path.resolve(__dirname,'../components/CommunityReportCard.tsx'),{...theme,
 '@/constants/Theme':{GasTaColors:{},colors:{},palette:{},radii:{},spacing:{}},
 '@/constants/communityReports':{VERIFY_CONFIRMATIONS_REQUIRED:3},
 '@/lib/format':{formatCurrency:()=> '₱70.00',formatRelativeReportAge:()=> '2h ago',formatDate:()=> 'Oct 9'},
 '@/lib/services/communityReports':{isExpiredCommunityReport:()=>false,isHistoricalCommunityReport:()=>historical},
 });
 await h.flush({report:{status,confirmation_count:up,dispute_count:down,held_upvotes:held,reported_price:70,station:{name:'Real station'},fuel_type:{name:'RON 91'}},awaiting:true});
 assert(text(h.tree).includes(label));assert(text(h.tree).includes('₱70.00'));assert(find(h.tree,n=>n.props?.label==='RON 91')); assert(!text(h.tree).includes('Unknown address'));
});

test('vote controls identify accuracy and have an accessible net score',async()=>{
 const env=screen();await env.h.flush({});button(env.h,'Confirm').props.onPress();await env.h.flush();
 assert(text(arrow(env.h,true)).includes('Accurate'));assert(text(arrow(env.h,false)).includes('Not accurate'));
 arrow(env.h,true).props.onPress();await env.h.flush();
 assert.equal(arrow(env.h,true).props.accessibilityState.selected,true);
 assert(find(env.h.tree,n=>n.props?.accessibilityLabel==='Vote score 1'));
});
