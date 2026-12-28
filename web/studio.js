(() => {
'use strict';
const $=id=>document.getElementById(id);
function el(tag,cls='',text=''){
 const n=document.createElement(tag); n.className=cls; n.textContent=text;return n;
}
let timer;
function notify(message,bad=false){
 const n=$('notice');n.hidden=false;n.textContent=message;n.classList.toggle('problem',bad);
 clearTimeout(timer);timer=setTimeout(()=>n.hidden=true,bad?8000:3500);
}
async function api(path,body){
 const res=await fetch('/api/'+path,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const data=await res.json().catch(()=>({}));
 if(!res.ok)throw new Error(res.status===403?'接続が切れました。起動時のパネルを開き直してください。':typeof data.detail==='string'?data.detail:'設定を確認してやり直してください。');
 return data;
}
function btn(title,fn,cls=''){
 const b=el('button',cls,title);
 b.onclick=async()=>{b.disabled=true;try{await fn()}catch(e){notify(e.message,true)}finally{b.disabled=false}};
 return b;
}
function line(...nodes){const l=el('div','actionline');l.append(...nodes);return l}
const pages={
 home:['ホーム','M3 10l9-7 9 7v11H3z M9 21v-7h6v7'],
 avatar:['アバター','M12 3a5 5 0 1 1 0 10 5 5 0 1 1 0-10 M3 21q1-7 9-7t9 7'],
 persona:['キャラクター','M3 4h18v13H9l-6 4z M7 9h10M7 13h6'],
 ai:['AI・翻訳','M12 2l2.7 7.3L22 12l-7.3 2.7L12 22l-2.7-7.3L2 12l7.3-2.7z'],
 voice:['音声','M9 5a3 3 0 1 1 6 0v6a3 3 0 1 1-6 0z M5 10a7 7 0 0 0 14 0M12 17v5M9 22h6'],
 stage:['背景・カメラ','M3 4h18v16H3z M3 17l5-6 4 4 4-5 5 7 M14 8h.1'],
 stream:['配信・録画','M6 6q-6 6 0 12M18 6q6 6 0 12M9 9q-3 3 0 6M15 9q3 3 0 6M12 12h.1'],
 connect:['配信先・API','M10 13a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l2-2'],
 schedule:['予約','M4 5h16v16H4zM8 3v4m8-4v4M4 10h16M8 15h4'],
 tools:['実況・テスト','M3 7h18v12H3zM7 13h4m-2-2v4m6-2h.5m2-2h.5'],
 audience:['記憶・フィルター','M12 22s8-5 8-14V5l-8-3-8 3v3q0 9 8 14z M8 11l3 3 5-6'],
 report:['レポート・料金','M4 20V10m8 10V4m8 16v-7'],
 system:['設定・拡張','M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4']
};
const main=document.querySelector('main'),lanes=[el('div','lane'),el('div','lane')];
const [op,manual,dummy,game,vmc,say,voices,faces,obs,models,preview,live,cam,texts,background,feeds,logs]=main.querySelectorAll('.col > .card,.col > .feeds');
main.replaceChildren(...lanes);
const cards=[];
function mount(n,routes,lane=0){
 lanes[lane].append(n);cards.push([n,routes.split(' '),lane]);return n;
}
function panel(title,routes,desc,lane=0){
 const n=el('section','card');n.append(el('h2','',title));
 if(desc)n.append(el('div','studio-description',desc));
 return mount(n,routes,lane);
}
let page='home',studio,step=-1,latest;
const nav={};
function go(key){
 if(!Object.hasOwn(pages,key))key='home';
 page=key;
 $('page-name').textContent=pages[key][0];
 for(const k of Object.keys(nav))nav[k].classList.toggle('active',k===page);
 const counts=[0,0];
 for(const [n,keys,l] of cards){n.hidden=!keys.includes(page);if(!n.hidden)counts[l]++}
 lanes[1].hidden=!counts[1];main.classList.toggle('single',!counts[1]);
 $('starter').hidden=key!=='home';
 history.replaceState(null,'','#'+page);
 window.scrollTo(0,0);
 if(key==='avatar')library();
 if(key==='audience')memory();
 refreshReport();
}
for(const [key,[name,path]] of Object.entries(pages)){
 const group={home:'STUDIO',stream:'ON AIR',audience:'MANAGE'}[key];
 if(group)$('routes').append(el('small','',group));
 const b=btn(name,()=>{if(step>=0){step=-1;$('tour').hidden=true}go(key)});
 b.insertAdjacentHTML('afterbegin','<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+path+'"/></svg>');
 $('routes').append(b);nav[key]=b;
}
const launch=el('div','quick');
launch.append(btn('＋ アバター管理',()=>go('avatar')),btn('配信先の設定',()=>go('connect')),btn('配信・録画へ →',()=>go('stream'),'primary'));
preview.append(launch);
mount(preview,'home avatar stage voice stream');
mount(feeds,'home',1);
mount(manual,'home tools',1);
mount(say,'home voice',1);
mount(op,'home tools');
mount(models,'avatar',1);
const shelf=el('div','shelf');models.append(shelf);
let listId=0;
async function library(){
 const id=++listId;
 const data=await api('models');
 if(id!==listId)return;
 shelf.replaceChildren();
 for(const m of data.items){
  const active=m.id===data.active;
  const tile=el('div','tile'+(active?' active':''));
  const fallback=el('div','fallback',m.name.slice(0,1));
  const img=el('img');img.alt=m.name;img.onerror=()=>img.replaceWith(fallback);
  if(m.id==='sample') img.src='/static/demo.png';
  else if(m.id==='default')tile.append(fallback);
  else img.src='/api/models/'+m.id+'/thumbnail';
  if(m.id!=='default')tile.append(img);
  tile.append(el('strong','',m.name));
  const actions=line();
  if(!active)actions.append(btn('使用',async()=>{await api('models/select',{id:m.id});await library()},'small'));
  else actions.append(el('small','','使用中'));
  if(m.id.length===64){
   actions.append(btn('名前',async()=>{
    const name=prompt('表示名',m.name);
    if(name){await api('models/manage',{action:'rename',id:m.id,name});await library()}
   },'small'));
   if(!active)actions.append(btn('削除',async()=>{
    if(confirm(m.name+' の保存コピーを削除しますか？ 元のファイルは残ります。')){
     await api('models/manage',{action:'delete',id:m.id});await library()
    }
   },'small danger-text'));
  }
  tile.append(actions);shelf.append(tile);
 }
}
window.addEventListener('library-change',()=>library().catch(e=>notify(e.message,true)));
const forms=[];
const checks={ai:'AI',tts:'音声',youtube:'YouTube',twitch:'Twitch',x:'X',stream:'送信先'};
function form(title,route,desc,fields,probes=[],lane=0){
 const n=panel(title,route,desc,lane),grid=el('div','fields'),items={};
 for(const [key,text,kind='text'] of fields){
  const label=el('label'),input=el(Array.isArray(kind)?'select':kind==='area'?'textarea':'input');
  input.id='s-'+key;input.autocomplete='off';
  if(Array.isArray(kind)){
    for(const x of kind){const [v,t]=x.split('|');input.append(new Option(t||v,v))}
  } else if(kind!=='area')input.type=kind;
  if(kind==='password')input.autocomplete='new-password';
  if(kind==='area')label.className='wide';
  if(kind==='number')input.step='any';
  if(kind==='checkbox'){label.className='toggle';label.append(input,text)}
  else label.append(el('span','',text),input);
  items[key]=input;grid.append(label);
 }
 n.append(grid);
 const status=el('small');
 const row=line(btn('保存して反映',async()=>{
  const fields={},keys={};
  for(const [k,i] of Object.entries(items)){
   if(i.type==='password'){if(i.value)keys[k]=i.value;continue}
   const val=i.type==='checkbox'?i.checked:i.type==='number'?Number(i.value):i.value;
   if(val!==studio.fields[k])fields[k]=val;
  }
  if(!Object.keys(fields).length&&!Object.keys(keys).length){notify('変更はありません。');return}
  studio=await api('studio',{fields,keys});fill(items);notify('保存しました');status.textContent='保存済み';
 },'primary'));
 for(const kind of probes)row.append(btn(checks[kind]+'を確認',async()=>{
   status.textContent='保存済み設定で確認中…';
   try{status.textContent=(await api('studio/test',{kind})).message}
   catch(e){status.textContent=e.message;throw e}
 }));
 row.append(status);n.append(row);forms.push(items);
 return n;
}
function fill(items){
 for(const [k,i] of Object.entries(items)){
  if(i.type==='password'){
    i.value='';i.placeholder=studio.keys[k]?'設定済み ・ 空欄なら維持':studio.windows?'未設定':'環境変数で設定';
    i.disabled=!studio.windows;
    if(!i.parentNode.querySelector('button')){
      i.parentNode.append(btn('保存キーを解除',async()=>{
       if(confirm('この接続のキーを無効化しますか？')){
        studio=await api('studio',{keys:{[k]:''}});fill(items);notify('解除しました');
       }
      },'small'));
    }
  }else if(i.type==='checkbox')i.checked=!!studio.fields[k];
  else i.value=studio.fields[k]??'';
 }
}
const C='checkbox',N='number',P='password';
form('話し方と性格','persona','既存のキャラクター指示に加えます。デモは定型応答のため、性格を反映するには生成AIを接続してください。',[
 ['character.name','名前'],['character.pronoun','一人称'],['character.personality','性格・背景','area'],['character.tone','口調・語尾・話し方の例','area']]);
const profiles=panel('プロフィール','persona','使用中のVRM（衣装）、背景、声、性格と動きをまとめて保存します。先に各設定を保存してください。');
const pname=el('input');pname.id='profile-name';pname.placeholder='例　朝の雑談用';pname.maxLength=40;
const profileList=el('div');
async function profile(action,name){
 if(!name)return;
 if(action==='remove'&&!confirm(name+' を削除しますか？'))return;
 if(action==='save'&&studio.profiles.includes(name)&&!confirm('既存のプロフィールを上書きしますか？'))return;
 studio=await api('profiles',{action,name});showProfiles();pname.value='';
 if(action==='load'){forms.forEach(fill);go('home')}
 notify('プロフィールを更新しました。');
}
profiles.append(line(pname,btn('現在の組み合わせを保存',()=>profile('save',pname.value.trim()))),profileList);
function showProfiles(){
 profileList.replaceChildren();
 for(const name of studio.profiles){
  const row=el('div','entry');row.append(el('span','',name),btn('読み込む',()=>profile('load',name)),btn('削除',()=>profile('remove',name),'danger-text'));profileList.append(row);
 }
}
form('表情・ジェスチャー','avatar persona','発言内容と感情に合わせて手ぶりと表情を補います。動きの大きさは0〜1.5、表情は0〜1です。',[
 ['studio.gesture','セリフ連動',C],['avatar.look_at_camera','カメラ目線',C],['avatar.motion','動きの大きさ',N],['avatar.emotion_strength','表情の強さ',N],
 ['avatar.subtitles','字幕',C],['avatar.show_comment','コメント表示',C]]);
mount(faces,'avatar',1);mount(vmc,'avatar');
form('AIの接続','ai','APIキーはWindowsユーザーごとに暗号化します。モデル名は提供元に合わせて変更してください。接続テストでは返答を生成しません。',[
 ['llm.provider','サービス',['dummy|デモ（定型応答）','openai|OpenAI','anthropic|Anthropic','ollama|Ollama']],
 ['llm.model','モデル名'],['llm.api_key','APIキー',P],['llm.base_url','ローカル互換APIのURL（公式APIは空欄）'],['llm.max_tokens','最大出力トークン',N],['llm.history_turns','履歴の往復数',N]],['ai']);
form('翻訳と雑談','ai','返信対象のコメントを同じAIで翻訳し、ログに表示します。翻訳にも呼び出しが発生します。',[
 ['studio.language','翻訳先',['|オフ','日本語','English','한국어','中文']],['director.idle_talk','起動時に自動雑談',C],['director.idle_interval','雑談間隔（秒）',N]]);
form('予算と停止条件','ai report','OpenAI・Anthropic（互換APIを含む）の生成リクエストごとに計上。翻訳や失敗も含みます。単価は自分で設定する概算値で、実請求額ではありません。上限0は無制限。',[
 ['studio.price','1回の想定額（円）',N],['studio.limit','月の概算額上限（円）',N],['studio.calls','月の回数上限',N]]);
form('音声の初期設定','voice','字幕のみでも使用できます。Irodori は別途セットアップが必要です。音量は0〜2。',[
 ['tts.engine','起動時のエンジン',['silent|字幕のみ','auto|自動','irodori|Irodori-TTS','sbv2|Style-Bert-VITS2']],
 ['avatar.volume','音量',N],['tts.irodori.url','Irodori URL'],['tts.irodori.voice','Irodori 話者'],['tts.irodori.style','Irodori スタイル'],['tts.url','SBV2 URL'],['tts.model_name','SBV2 モデル名'],['tts.speaker_name','SBV2 話者'],['tts.style','SBV2 スタイル']],['tts'],1);
mount(voices,'voice');
mount(background,'stage',1);mount(cam,'stage');mount(texts,'stage',1);
mount(live,'stream',1);mount(obs,'stream');
mount(game,'tools');mount(dummy,'tools');
form('映像の送信先','connect','OBSで送信する場合は空欄で構いません。URL変更時はキーも入力し直してください。接続テストでは映像を送りません。',[
 ['stream.url','RTMP / RTMPS サーバーURL'],['stream.key','ストリームキー',P],['scenes.stream_title','配信タイトル'],['stream.record','同時録画',C],
 ['stream.width','幅（px）',N],['stream.height','高さ（px）',N],['stream.fps','フレームレート',N],['stream.bitrate','映像 kbps',N],['stream.keyframe_sec','キーフレーム間隔',N],['stream.encoder','エンコーダー',['auto','x264','nvenc','qsv','amf']]],['stream']);
form('YouTube','connect','YouTube Data API v3 を有効にして視聴ページを指定します。接続確認はAPIの利用枠を消費します。',[
 ['chat.youtube.enabled','コメント受信',C],['chat.youtube.video','視聴URLまたは動画ID'],['chat.youtube.api_key','YouTube APIキー',P],['chat.youtube.mode','取得方法',['stream','poll']]],['youtube'],1);
form('X','connect','付属のChrome拡張機能を使います。設定後に拡張機能側の送信もオンにしてください。',[
 ['chat.x.enabled','コメント受信',C],['chat.x.extension_id','拡張機能ID']],['x'],1);
form('Twitch','connect','匿名IRCの読み取りを試みます。新着コメントで受信を確認してください。',[
 ['chat.twitch.enabled','コメント受信',C],['chat.twitch.channel','チャンネル名']],['twitch'],1);
form('コメントの選び方','audience','投げ銭は最優先。初見・常連はサービスと表示名から推定し、常連は3件目から優先します。連投・重複・URLや設定を変更させる指示の一部を除外します。',[
 ['director.superchat_first','投げ銭優先',C],['studio.priority','通常コメント',['normal|通常','new|初見優先','regular|常連優先']],['studio.guard','迷惑コメント対策',C],['studio.cooldown','同じ人の投稿間隔（秒）',N],['studio.ng','追加NGワード（1行ずつ）','area']]);
form('視聴者の記憶','audience','同じ配信サイト・表示名の直近コメントと件数をこのPCに保存し、返信時にAIへ渡します。利用前に視聴者へ告知してください。',[
 ['studio.memory','記憶を使う',C],['studio.days','保存期間（日）',N]]);
const audience=panel('保存された記憶','audience','削除時は返信待ちと会話履歴もリセットします。ログ・レポートは別管理です。');
const audienceList=el('div');
async function memory(){
 try{
 const values=await api('audience');audienceList.replaceChildren();
 if(!Object.keys(values).length)audienceList.append(el('p','hint','まだ記憶はありません。'));
 for(const [user,item] of Object.entries(values)){
  const row=el('div','entry');
  row.append(el('span','',user+' ・ '+item.count+'件　'+item.text),btn('削除',async()=>{if(confirm('この記憶を削除しますか？')){await api('audience',{user});memory()}}));
  audienceList.append(row);
 }
 }catch(e){notify(e.message,true)}
}
audience.append(audienceList,line(btn('すべての記憶を削除',async()=>{if(confirm('保存した視聴者の記憶をすべて削除しますか？')){await api('audience',{all:true});memory()}},'danger-text')));
const reservations=panel('開始・終了を予約','schedule','このPCの時刻を使用します。アプリ起動中のみ有効です。再起動・スリープで開始できなかった予約は繰り越しません。終了すると映像送信が停止します。配信サービス側の終了も確認してください。');
const times=el('div','fields');
function timeField(title,delay){
 const label=el('label','',title),n=el('input');n.type='datetime-local';
 n.value=new Date(Date.now()+delay*60000-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16);
 label.append(n);times.append(label);return n;
}
const start=timeField('開始日時',10),end=timeField('終了日時',40);
const mode=el('select');mode.append(new Option('録画のみ','record'),new Option('外部配信','stream'));
const modeLabel=el('label','','動作');modeLabel.append(mode);times.append(modeLabel);
const scheduleInfo=el('div');scheduleInfo.id='schedule-info';
reservations.append(times,line(btn('予約する',async()=>{
 const live=mode.value==='stream';
 if(!confirm((live?'外部に配信します。送信先 '+studio.fields['stream.url']:'録画します。')+'\n'+start.value+' 〜 '+end.value+'\n予約を確定しますか？'))return;
 await api('schedule',{mode:mode.value,start:Date.parse(start.value)/1000,end:Date.parse(end.value)/1000,confirmed:true});
 await refreshReport();
},'primary'),btn('予約を解除',async()=>{
 if(confirm('予約を解除しますか？ 実行中の予約配信・録画も停止します。')){await api('schedule',{cancel:true});refreshReport()}
})),scheduleInfo);
const report=panel('セッション概要','report','アプリ起動または内蔵配信・録画の開始から集計しています。ピークは1分間のコメント数です。');
const metrics=el('div','metrics'),trend=el('div'),historyList=el('div');
report.append(metrics,trend,line(btn('レポートを書き出す',()=>{
 const a=el('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(latest,null,2)],{type:'application/json'}));a.download='aituber-report.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
})));
const historyPanel=panel('終了した配信・録画','report','直近30件をこのPCに保存します。');historyPanel.append(historyList);
const stamp=x=>new Date(x*1000).toLocaleString('ja-JP');
async function refreshReport(){
 if(!['schedule','report','home'].includes(page))return;
 try{
 latest=await api('report');
 const r=latest.current,plan=latest.schedule;
 scheduleInfo.textContent=plan?(plan.mode==='stream'?'配信':'録画')+'　'+stamp(plan.start)+' 〜 '+stamp(plan.end):latest.event||'予約なし';
 nav.schedule.title=scheduleInfo.textContent;
 metrics.replaceChildren();
 for(const [k,v] of Object.entries({'コメント':r.comments,'返答':r.replies,'投げ銭':r.paid,'除外':r.blocked,'AI 呼び出し':r.ai,'今月の回数':latest.month.calls,'今月の概算':Number(latest.month.yen.toFixed(3))+' 円'})){
  const n=el('div','metric',k);n.append(el('strong','',String(v)));metrics.append(n)
 }
 trend.textContent='ピーク　'+(r.peak.length?r.peak[0].join(' ・ ')+'件':'集計中')+'　　頻出語　'+(r.topics.map(t=>t.join(' × ')).join('　')||'集計中');
 historyList.replaceChildren();
 if(!latest.history.length)historyList.append(el('p','hint','まだ記録はありません。'));
 for(const item of latest.history)historyList.append(el('div','entry',stamp(item.start)+'　'+Math.ceil((item.end-item.start)/60)+'分　コメント '+item.comments+'件　返答 '+item.replies+'件　'+item.topics.map(t=>t[0]).join(' / ')));
 }catch(e){if(page==='report')notify(e.message,true)}
}
setInterval(refreshReport,7000);
const pluginPanel=form('コメント拡張','system','plugins フォルダの JSON を読み込み、条件に合うコメントに固定のセリフを返します。実行コードは読み込みません。',[
 ['studio.plugins','拡張機能を使う',C]]);
const installed=el('div','hint');pluginPanel.append(installed);
const settings=panel('AITuber Studio　1.0.0','system','公開用ソースと個人データを分けて管理します。更新する前に配信と録画を停止してください。');
const guide=el('a','setup-link','接続ガイド ↗');guide.href='/static/setup.html';guide.target='_blank';guide.rel='noopener';
settings.append(line(guide,btn('設定を更新',()=>location.reload())),el('p','hint','Windows版の更新はスタートメニューの「AITuber Studio 更新」から、新しい署名済みパッケージを選びます。'));
mount(logs,'system report');
const steps=[
 ['home','はじめに','ロボットの「あいさつを試す」で動作確認できます。配信や課金は始まりません。'],
 ['avatar','アバターを選ぶ','VRMを追加するか、そのままサンプルを使えます。'],
 ['persona','キャラクターを作る','名前、性格、口調を入力し、保存してください。'],
 ['ai','応答方法を選ぶ','最初はデモがおすすめです。生成AIを使う場合はモデルとキーを保存して接続を確認します。'],
 ['voice','音声を確認する','音声サーバーがない場合は「字幕のみ」で進めます。'],
 ['connect','配信先を設定する','必要なサービスだけ保存してください。OBSでの配信やローカル録画には設定不要です。']
];
function tour(index){
 step=index;
 const n=$('tour');n.hidden=false;
 const [route,title,desc]=steps[index];
 go(route);
 const info=el('div','steps');info.append(el('span','kicker','SETUP　'+(index+1)+' / '+steps.length),el('strong','',title),el('p','',desc));
 const finish=async()=>{studio=await api('studio',{fields:{'studio.setup':true}});n.hidden=true;step=-1;go('home')};
 n.replaceChildren(info);
 if(index)n.append(btn('戻る',()=>tour(index-1)));
 n.append(btn('あとで',finish),btn(index===steps.length-1?'完了':'次へ →',async()=>{
  if(index===steps.length-1)await finish();else tour(index+1);
 },'primary'));
}
$('open-tour').onclick=()=>tour(0);
go(location.hash.slice(1)||'home');
api('studio').then(data=>{
 studio=data;forms.forEach(fill);showProfiles();
 installed.textContent='読み込み済み　'+(studio.plugins.join('、')||'なし');
 if(!studio.fields['studio.setup']&&page==='home')tour(0);
}).catch(e=>notify(e.message,true));
})();
