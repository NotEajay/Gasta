const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ts=require('../node_modules/typescript');
const {harness,find}=require('./componentHarness.cjs');
const {theme}=require('./currentLowestHarness.cjs');
const root=path.resolve(__dirname,'..'),auth={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'lib/auth.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:auth,window:{},process:{env:{}},require:name=>name==='expo-web-browser'?{maybeCompleteAuthSession(){}}:name==='react-native'?{Platform:{OS:'ios'}}:name==='@/lib/supabase'?{isSupabaseConfigured:true,supabase:{}}:{}});
function screen(mode='signin',options={}){
 const calls=[],navigations=[];
 const h=harness(path.join(root,'app/(auth)/login.tsx'),{
  '@/constants/Theme':theme,'@/lib/auth':auth,
  '@/hooks/useResponsive':{useResponsive:()=>({isCompact:false,isDesktop:false,isLandscape:false,formMaxWidth:440,horizontalPadding:20})},
  'expo-router':{useLocalSearchParams:()=>({mode}),router:{push:p=>navigations.push(p),replace:p=>navigations.push(p)}},
  '@/context/AuthProvider':{useAuth:()=>({signIn:async(...args)=>{calls.push(['signin',...args]);return options.signIn??{error:null}},signUp:async(...args)=>{calls.push(['signup',...args]);return{error:null,needsVerification:true}},signInWithGoogle:async()=>{calls.push(['google']);return{error:null,pendingRedirect:true}}})},
  '@/lib/navigation':{goHome:()=>navigations.push('home'),goToVerifyEmail:e=>navigations.push({verify:e})},
 },options.platform??'ios',options.nativeWindow?{window:{}}:{});
 return{h,calls,navigations,field:label=>find(h.tree,n=>n.props?.label===label),async fill(label,value){find(h.tree,n=>n.props?.label===label).props.onChangeText(value);await h.flush()}};
}
test('redesigned sign in keeps validation and successful login routing',async()=>{
 const s=screen();await s.h.flush({});await s.field('Sign In').props.onPress();await s.h.flush();assert.equal(s.calls.length,0);
 assert(find(s.h.tree,n=>n.props?.accessibilityRole==='alert'&&n.props.children==='Email address is required.'));
 await s.fill('Email address','alex@example.test');await s.fill('Password','ExamplePass123!');await s.field('Sign In').props.onPress();await s.h.flush();
 assert.equal(s.calls[0][0],'signin');assert.equal(s.navigations[0],'home');s.h.unmount();
});
test('sign up still blocks mismatched passwords and routes to verification after registration',async()=>{
 const s=screen('signup');await s.h.flush({});await s.fill('Full name','Alex Rivera');await s.fill('Email address','alex@example.test');await s.fill('Password','ExamplePass123!');await s.fill('Confirm password','Different123!');
 await s.field('Create Account').props.onPress();await s.h.flush();assert.equal(s.calls.length,0);
 assert(find(s.h.tree,n=>n.props?.children==='Passwords do not match.'));
 await s.fill('Confirm password','ExamplePass123!');await s.field('Create Account').props.onPress();await s.h.flush();
 assert.equal(s.calls[0][0],'signup');assert.equal(s.calls[0][3],'Alex Rivera');assert.equal(s.navigations[0].verify,'alex@example.test');s.h.unmount();
});
test('email verification and pending Google OAuth redirect retain their original routing',async()=>{
 const s=screen('signin',{signIn:{error:'Please verify your email'}});await s.h.flush({});await s.fill('Email address',' alex@example.test ');await s.fill('Password','ExamplePass123!');await s.field('Sign In').props.onPress();await s.h.flush();
 assert.equal(s.navigations[0].verify,'alex@example.test');
 await s.field('Continue with Google').props.onPress();await s.h.flush();assert(s.calls.some(call=>call[0]==='google'));assert(!s.navigations.includes('home'));s.h.unmount();
});
test('password visibility keeps the value, autofill and edit callback intact',async()=>{
 const edits=[];const props={label:'Password',value:'ExamplePass123!',secureTextEntry:true,autoComplete:'new-password',onChangeText:v=>edits.push(v)};
 const h=harness(path.join(root,'components/auth/AuthTextField.tsx'),{'@/constants/Theme':theme});await h.flush(props);
 const input=()=>find(h.tree,n=>n.type==='TextInput');assert.equal(input().props.secureTextEntry,true);assert.equal(input().props.autoCapitalize,'none');assert.equal(input().props.autoCorrect,false);
 find(h.tree,n=>n.props?.accessibilityLabel==='Show password').props.onPress();await h.flush();assert.equal(input().props.secureTextEntry,false);assert.equal(input().props.value,props.value);assert.equal(input().props.autoComplete,'new-password');
 input().props.onChangeText('Changed123!');assert.equal(edits[0],'Changed123!');
 find(h.tree,n=>n.props?.accessibilityLabel==='Hide password').props.onPress();await h.flush();assert.equal(input().props.secureTextEntry,true);h.unmount();
});

test('native sign in loads with a global window object that has no browser location',async()=>{
 const s=screen('signin',{platform:'android',nativeWindow:true});
 await s.h.flush({});
 assert(s.field('Sign In'));
 await s.fill('Email address','alex@example.test');await s.fill('Password','ExamplePass123!');
 await s.field('Sign In').props.onPress();await s.h.flush();assert.equal(s.navigations[0],'home');s.h.unmount();
});
test('native OAuth callback uses app linking when window exists without location or localStorage',async()=>{
 const exchanged=[],navigated=[];
 const h=harness(path.join(root,'app/auth/callback.tsx'),{
  'expo-router':{useGlobalSearchParams:()=>({code:'native-code'}),useRouter:()=>({replace:href=>navigated.push(href)})},
  'expo-linking':{createURL:p=>'gasta://'+p,getInitialURL:async()=>null},
  'expo-web-browser':{maybeCompleteAuthSession:()=>({type:'failed',message:'Native completion is handled by linking'})},
  '@/lib/auth':{createSessionFromUrl:async url=>{exchanged.push(url);return{session:{user:{id:'native-user'}},error:null}}},
  '@/lib/navigation':{HOME_HREF:'/(tabs)/home'},'@/constants/Theme':theme,
 },'android',{window:{},URL,URLSearchParams,setInterval:()=>1,clearInterval(){},setTimeout:()=>2,clearTimeout(){}});
 await h.flush({});await h.flush();
 assert.equal(exchanged[0],'gasta://auth/callback?code=native-code');
 assert(navigated.includes('/(tabs)/home'));h.unmount();
});
