const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const ts=require('../node_modules/typescript');
const {harness,find}=require('./componentHarness.cjs');
const root=path.resolve(__dirname,'..');
function load(file){const exports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports});return exports}
const reference={id:'model',brand:'Toyota',model:'Vios',year:null,fuel_type_id:null,fuel_efficiency_km_per_liter:null};
const car={id:'car',user_id:'owner',nickname:'Family car',brand:'Toyota',model:'Innova',year:2023,fuel_type_id:'diesel-id',fuel_efficiency_km_per_liter:12,last_refill_price:65};
function setup({lookup=async()=> 'DIESEL',fuelId=async code=>code,create=async args=>({...args,id:'new',user_id:'owner'})}={}){
 const writes=[],updates=[],alerts=[];let rows=[car];const user={id:'owner'};
 const h=harness(path.join(root,'app/(tabs)/vehicles.tsx'),{
 '@/constants/Theme':load('constants/Theme.ts'),'@/constants/fuelTypes':load('constants/fuelTypes.ts'),
 '@/constants/fuelTypePresentation':{getFuelTypePresentation:code=>({primaryLabel:code})},
 '@/context/AuthProvider':{useAuth:()=>({user,loading:false})},'@/context/TabBarVisibility':{useTabBarScrollHandler:()=>()=>{}},
 '@/lib/supabase':{isSupabaseConfigured:true},'@/lib/format':{formatCurrency:()=>'',formatDate:()=>''},
 'expo-router':{useRouter:()=>({navigate(){},push(){}})},'react-native':{Alert:{alert:(...args)=>alerts.push(args)}},
 '@/lib/services/vehicles':{fetchVehicles:async()=>rows,fetchArchivedVehicles:async()=>[],fetchSharedVehicles:async()=>[],fetchVehicleCatalog:async()=>[reference],fetchFuelTypeCodeById:lookup,fetchFuelTypeIdByCode:fuelId,
 createVehicle:async args=>{writes.push(args);return create(args)},updateVehicle:async args=>{updates.push(args);return{...car,...args}},getVehicleHistoryStatus:async()=>({state:'has-history'})},
 });
 const field=label=>find(h.tree,node=>node.props?.label===label);
 return{h,writes,updates,alerts,field,async ready(){await h.flush({})},async add(){find(h.tree,node=>node.props?.accessibilityLabel==='Add vehicle').props.onPress();await h.flush()},async edit(){find(h.tree,node=>node.props?.accessibilityLabel==='More vehicle actions').props.onPress();await h.flush();find(h.tree,node=>node.props?.accessibilityLabel==='Edit vehicle').props.onPress();await h.flush()},fill(){for(const[label,value]of[['Vehicle name','Work car'],['Brand','Honda'],['Model','City'],['Year','2024'],['Fuel efficiency (km/L)','15']])field(label).props.onChangeText(value);field('Fuel type').props.onChange('RON_95')}};
}
test('catalog selection preserves a typed nickname and requires the unknown specifications',async()=>{
 const s=setup();await s.ready();await s.add();s.field('Vehicle name').props.onChangeText('City errands');await s.h.flush();
 find(s.h.tree,n=>n.props?.accessibilityLabel==='Find a model in the catalog').props.onPress();await s.h.flush();s.field('Search vehicle catalog').props.onChangeText('Toyota Vios');await s.h.flush();
 find(s.h.tree,n=>n.props?.accessibilityLabel==='Use Toyota Vios').props.onPress();await s.h.flush();
 assert.equal(s.field('Vehicle name').props.value,'City errands');assert.equal(s.field('Brand').props.value,'Toyota');assert.equal(s.field('Year').props.value,'');assert.equal(s.field('Fuel type').props.value,'');assert.equal(s.field('Fuel efficiency (km/L)').props.value,'');
 await s.field('Add vehicle').props.onPress();await s.h.flush();assert.equal(s.writes.length,0);
 assert.equal(s.field('Fuel type').props.error,'This field is required');s.h.unmount();
});
test('repeated saves while fuel lookup is in flight produce only one vehicle',async()=>{
 let release;const waiting=new Promise(resolve=>release=resolve);let lookups=0;
 const s=setup({fuelId:()=>{lookups++;return waiting}});await s.ready();await s.add();s.fill();await s.h.flush();
 const save=s.field('Add vehicle').props.onPress;const first=save();await save();assert.equal(lookups,1);release('RON_95');await first;assert.equal(s.writes.length,1);assert.equal(s.writes[0].lastRefillPrice,undefined);s.h.unmount();
});
test('editing loads and preserves the stored fuel rather than reusing the previous form default',async()=>{
 const s=setup();await s.ready();await s.edit();assert.equal(s.field('Fuel type').props.value,'DIESEL');assert.equal(s.field('Last refill price (₱/L, optional)').props.value,'65');
 s.field('Vehicle name').props.onChangeText('Renamed family car');await s.h.flush();await s.field('Update vehicle').props.onPress();assert.equal(s.updates[0].fuelTypeId,'DIESEL');assert.equal(s.updates[0].lastRefillPrice,65);s.h.unmount();
});
test('failed saves retain the draft and allow retry',async()=>{
 let fail=true;const s=setup({create:async args=>{if(fail)throw Error('Temporary failure');return{...args,id:'new',user_id:'owner'}}});await s.ready();await s.add();s.fill();await s.h.flush();await s.field('Add vehicle').props.onPress();await s.h.flush();
 assert.equal(s.field('Vehicle name').props.value,'Work car');assert.equal(s.field('Model').props.value,'City');assert.equal(s.field('Add vehicle').props.disabled,false);
 fail=false;await s.field('Add vehicle').props.onPress();assert.equal(s.writes.length,2);s.h.unmount();
});


test('opening another add form clears the previous year, efficiency and price',async()=>{
 const s=setup();await s.ready();await s.add();s.fill();await s.h.flush();await s.field('Add vehicle').props.onPress();await s.h.flush();await s.add();
 for(const label of ['Vehicle name','Brand','Model','Year','Fuel efficiency (km/L)','Last refill price (₱/L, optional)'])assert.equal(s.field(label).props.value,'',label);
 assert.equal(s.field('Fuel type').props.value,'RON_91');s.h.unmount();
});

const entryChoice=(s,label)=>find(s.h.tree,n=>n.props?.accessibilityLabel===label);
test('manual and catalog entry are distinct choices and details remain visible while searching',async()=>{
 const s=setup();await s.ready();await s.add();s.fill();await s.h.flush();
 assert.equal(entryChoice(s,'Enter vehicle details manually').props.accessibilityState.checked,true);
 assert(find(s.h.tree,n=>n.props?.testID==='vehicle-detail-fields'));
 entryChoice(s,'Find a model in the catalog').props.onPress();await s.h.flush();
 assert.equal(entryChoice(s,'Find a model in the catalog').props.accessibilityState.checked,true);
 assert.equal(s.field('Brand').props.value,'Honda');assert.equal(s.field('Model').props.value,'City');
 assert.equal(s.field('Year').props.value,'2024');assert.equal(s.field('Fuel efficiency (km/L)').props.value,'15');
 assert(find(s.h.tree,n=>n.props?.testID==='vehicle-detail-fields'));assert.equal(s.writes.length,0);s.h.unmount();
});
test('changing the selected catalog model does not clear the reference or fields until another model is chosen',async()=>{
 const s=setup();await s.ready();await s.add();entryChoice(s,'Find a model in the catalog').props.onPress();await s.h.flush();
 s.field('Search vehicle catalog').props.onChangeText('Toyota Vios');await s.h.flush();entryChoice(s,'Use Toyota Vios').props.onPress();await s.h.flush();
 s.field('Year').props.onChangeText('2024');s.field('Fuel type').props.onChange('RON_95');s.field('Fuel efficiency (km/L)').props.onChangeText('15');await s.h.flush();
 entryChoice(s,'Change catalog model').props.onPress();await s.h.flush();
 assert(find(s.h.tree,n=>n.props?.testID==='vehicle-selected-model'));
 assert.equal(s.field('Brand').props.value,'Toyota');assert.equal(s.field('Year').props.value,'2024');
 s.field('Search vehicle catalog').props.onChangeText('Toyota Vios');await s.h.flush();assert(entryChoice(s,'Use Toyota Vios'));
 assert.equal(s.writes.length,0);s.h.unmount();
});
test('switching to manual retains selected details and saves without the catalog reference',async()=>{
 const s=setup();await s.ready();await s.add();entryChoice(s,'Find a model in the catalog').props.onPress();await s.h.flush();
 s.field('Search vehicle catalog').props.onChangeText('Toyota Vios');await s.h.flush();entryChoice(s,'Use Toyota Vios').props.onPress();await s.h.flush();
 s.field('Year').props.onChangeText('2024');s.field('Fuel type').props.onChange('DIESEL');s.field('Fuel efficiency (km/L)').props.onChangeText('17');await s.h.flush();
 entryChoice(s,'Enter vehicle details manually').props.onPress();await s.h.flush();
 assert.equal(s.field('Brand').props.value,'Toyota');assert.equal(s.field('Model').props.value,'Vios');assert.equal(s.field('Year').props.value,'2024');
 assert.equal(s.field('Fuel type').props.value,'DIESEL');assert.equal(s.field('Fuel efficiency (km/L)').props.value,'17');
 assert.equal(find(s.h.tree,n=>n.props?.testID==='vehicle-model-search'),null);
 await s.field('Add vehicle').props.onPress();assert.equal(s.writes.length,1);assert.equal(s.writes[0].catalogId,null);s.h.unmount();
});
test('editing a catalog identity detaches the old reference without erasing other details',async()=>{
 const s=setup();await s.ready();await s.add();entryChoice(s,'Find a model in the catalog').props.onPress();await s.h.flush();
 s.field('Search vehicle catalog').props.onChangeText('Toyota Vios');await s.h.flush();entryChoice(s,'Use Toyota Vios').props.onPress();await s.h.flush();
 s.field('Vehicle name').props.onChangeText('Daily drive');s.field('Year').props.onChangeText('2024');s.field('Model').props.onChangeText('Vios G');await s.h.flush();
 assert.equal(find(s.h.tree,n=>n.props?.testID==='vehicle-selected-model'),null);assert.equal(entryChoice(s,'Enter vehicle details manually').props.accessibilityState.checked,true);
 assert.equal(s.field('Vehicle name').props.value,'Daily drive');assert.equal(s.field('Year').props.value,'2024');assert.equal(s.field('Model').props.value,'Vios G');s.h.unmount();
});

const successMessage=s=>find(s.h.tree,n=>n.props?.title&&n.props?.message&&typeof n.props?.onClose==='function');
test('successful vehicle creation uses branded feedback with the saved vehicle name',async()=>{
 const s=setup();await s.ready();await s.add();s.fill();await s.h.flush();await s.field('Add vehicle').props.onPress();await s.h.flush();
 const message=successMessage(s);assert(message);assert.equal(message.props.visible,true);assert.equal(message.props.title,'Vehicle added');assert.equal(message.props.detail,'Work car');
 assert.equal(s.alerts.length,0);message.props.onClose();await s.h.flush();assert(!successMessage(s));s.h.unmount();
});
test('feedback is shown after persistence and never claims a failed vehicle was saved',async()=>{
 let finish;const pending=new Promise(resolve=>finish=resolve);const s=setup({create:()=>pending});await s.ready();await s.add();s.fill();await s.h.flush();
 const saving=s.field('Add vehicle').props.onPress();await s.h.flush();assert(!successMessage(s));finish({...car,id:'new'});await saving;await s.h.flush();assert.equal(successMessage(s).props.title,'Vehicle added');s.h.unmount();
 const failed=setup({create:async()=>{throw Error('offline');}});await failed.ready();await failed.add();failed.fill();await failed.h.flush();await failed.field('Add vehicle').props.onPress();await failed.h.flush();assert(!successMessage(failed));assert.equal(failed.field('Vehicle name').props.value,'Work car');failed.h.unmount();
});
test('vehicle updates use the same feedback design and tab blur dismisses the message',async()=>{
 const s=setup();await s.ready();await s.edit();await s.field('Update vehicle').props.onPress();await s.h.flush();assert.equal(successMessage(s).props.title,'Vehicle updated');
 s.h.blur();await s.h.flush();assert(!successMessage(s));s.h.unmount();
});
