import { FING, clamp, sstep } from './rig.js';
const lerp = (a,b,u) => a+(b-a)*u;
const ease = (cur, goal, rate, dt) => {
  const u = 1-Math.exp(-dt*rate);
  for(let i=0;i<cur.length;i++) cur[i]=lerp(cur[i],goal[i],u);
};
const keys = ['t','pole','palm','fing','wrist'];
const sides = ['l','r'];
const blend = (a,b,u) => Object.fromEntries(keys.map(k=>[k,a[k].map((v,i)=>lerp(v,b[k][i],u))]));

// 肩の中央を原点に、腕の長さを1として指定。左右それぞれ外側が +x。
export function createStandIdle(rig, {rand=Math.random}={}) {
  const sw=rig.SW;
  const hand=(x,y,z,palm,fing=FING.RELAX,roll=0,pole=0.76)=>({
    t:[sw+x,y,z], pole:[pole*1.44,-.83,-.75], palm, fing, wrist:[0,0,roll]
  });
  const hands={
    rest: hand(.417,-.742,.401,[-1,-.24,.08],FING.RELAX,-.075,.59),
    soft: hand(.324,-.66,.565,[-1,-.55,.06],FING.SOFT,-.06,.68),
    open: hand(.365,-.61,.601,[-.86,.16,.22],FING.RELAX,-.05,.54),
    offer: hand(.22,-.26,.706,[-.5,.95,.14],FING.OPEN,.04,.58),
    explain: hand(.17,-.19,.68,[-1,.46,.21],FING.SOFT,.05,.67),
    welcome: hand(.38,-.17,.64,[-.44,.8,.42],FING.OPEN,.1,.59),
    delight: hand(.19,-.015,.643,[-1,.17,.16],FING.SOFT,.06,.6),
    accent: hand(.245,-.12,.701,[-1,-.13,.26],FING.RELAX,.08,.57),
  };
  const POSES={
    relax:{l:'rest',r:'rest'}, softL:{l:'soft',r:'rest'}, softR:{l:'rest',r:'soft'},
    openL:{l:'open',r:'soft'}, openR:{l:'soft',r:'open'}
  };
  const choose=list=>list[Math.floor(rand()*list.length)];
  const st={
    pose:'relax', poseTimer:3+rand()*4, weight:0, weightGoal:.58, weightTimer:4+rand()*4,
    facing:0, facingGoal:.045, look:[0,0], lookGoal:[0,0], lookTimer:6+rand()*6,
    cur:{l:blend(hands.rest,hands.rest,0),r:blend(hands.rest,hands.rest,0)},
    gest:{l:0,r:0}, gestTimer:0, lead:'r', action:'offer', paired:false,
    time:0, duration:0, quiet:1, beat:0, levelAvg:0, lean:0, energy:0
  };

  function update(t,dt,s) {
    const m=clamp(s.motion??1,0,1.5);
    const talking=!!s.talking, emo=s.emotion||'neutral';
    st.poseTimer-=dt;
    if(st.poseTimer<=0 && st.duration===0){
      st.pose=choose(Object.keys(POSES).filter(k=>k!==st.pose));
      st.poseTimer=6+rand()*6;
    }
    const P=POSES[st.pose];
    const lv=clamp(s.level||0,0,1);
    st.quiet=talking?0:st.quiet+dt;
    st.levelAvg+=(lv-st.levelAvg)*(1-Math.exp(-dt*3));
    st.beat+=(clamp((lv-st.levelAvg)*2,0,1)-st.beat)*(1-Math.exp(-dt*5));
    st.gestTimer-=dt;
    // ひと区切りごとに、準備・強調・余韻・戻りを作る。短い息継ぎで手を落とさない。
    if(talking && st.duration===0 && st.gestTimer<=0){
      st.lead=rand()<.72?(st.lead==='r'?'l':'r'):st.lead;
      const choices=({happy:['welcome','offer','delight'],surprised:['delight','accent'],
        sad:['explain','offer'],angry:['accent','explain'],relaxed:['offer','explain','welcome']})[emo]||['offer','explain','accent','welcome'];
      st.action=window.spokenGesture || choose(choices.filter(k=>k!==st.action));
      st.paired=emo==='surprised'||(emo==='happy'&&rand()<.46)||rand()<.12;
      st.time=0;
      st.energy=(emo==='sad'?.56:.82)+rand()*.16;
      st.duration=1.74+rand()*.86;
      st.gestTimer=st.duration+.52+rand()*1.35;
    }
    if(st.duration>0){
      st.time+=dt*(st.quiet>.36?1.2:1);
      if(st.time>st.duration+.18) st.duration=0;
    }
    for(const k of sides){
      const lead=k===st.lead;
      const phase=st.duration?(st.time-(lead?0:.14))/st.duration:1;
      const arc=sstep(phase/.31)*(1-sstep((phase-.55)/.45));
      const g=arc*(lead?1:st.paired?.74:.16)*st.energy*Math.min(1,m);
      st.gest[k]=g;
      const goal=blend(hands[P[k]],hands[lead?st.action:'explain'],g);
      const offset=k==='l'?0:1.67;
      goal.t[0]+=.042*Math.sin(Math.PI*g)+.011*m*Math.sin(t*1.27+offset);
      goal.t[1]+=.014*m*Math.sin(t*1.65+offset)+g*(.048*st.beat+.019*Math.sin(t*3.3+offset));
      goal.t[2]+=.025*Math.sin(Math.PI*g)+.008*m*Math.cos(t*1.4+offset);
      goal.wrist[2]+=.07*st.beat*g;
      // 手首と指は腕よりわずかに遅れて追いつく。
      for(const key of keys) ease(st.cur[k][key],goal[key],key==='fing'?5:key==='wrist'||key==='palm'?6.5:9,dt);
    }


    // ---- 重心（左右の脚）
    st.weightTimer -= dt;
    if (st.weightTimer <= 0) {
      const opts = [-1, 1, -1, 1, 0.25, -0.25];
      let g = opts[Math.floor(rand() * opts.length)];
      if (Math.abs(g - st.weightGoal) < 0.3) g = -st.weightGoal || 1;
      st.weightGoal = g;
      st.weightTimer = (talking ? 4 : 6) + rand() * 8;
      st.facingGoal = clamp(-g * 0.058 + (rand() - 0.5) * 0.12, -0.2, 0.2); // 体重をかけた側と逆へ少し向く
    }
    const prevW = st.weight;
    st.weight += (st.weightGoal - st.weight) * (1 - Math.exp(-dt * 1.6));
    const moving = clamp(Math.abs(st.weight - prevW) / Math.max(dt, 1e-3) / 1.2, 0, 1); // 移しているとき少し沈む
    st.facing += (st.facingGoal - st.facing) * (1 - Math.exp(-dt * 0.9));
    const w = st.weight;
    const wl = Math.max(0, w); // 左脚に体重 → 右脚がゆるむ
    const wr = Math.max(0, -w);

    // ---- まわりを見る（話していないとき、ときどき）
    st.lookTimer -= dt;
    if (st.lookTimer <= 0) {
      if (!talking && rand() < 0.55 && Math.abs(st.lookGoal[0]) < 0.01) {
        st.lookGoal = [(rand() < 0.5 ? -1 : 1) * (0.14 + rand() * 0.13), (rand() - 0.6) * 0.12];
        st.lookTimer = 1.4 + rand() * 1.8;
      } else {
        st.lookGoal = [0, 0];
        st.lookTimer = 5 + rand() * 9;
      }
    }
    if (talking || Math.abs(s.turn || 0) > 0.2) st.lookGoal = [0, 0]; // 話しているとき・相手を見ているときは、まわりを見ない
    ease(st.look, st.lookGoal, 3, dt);

    // ---- 全身
    const breath = Math.sin(t * 1.6);
    const sway = Math.sin(t * 0.42) * 0.006 + Math.sin(t * 0.77 + 1) * 0.003;
    const lean = .018*(st.gest.l+st.gest.r)*m;
    const leanGoal = { angry: 0.04, sad: 0.05, surprised: -0.05, happy: -0.01, relaxed: -0.02 }[emo] || 0;
    st.lean += (leanGoal-st.lean)*(1-Math.exp(-dt*3.5));
    const emoLean=st.lean*m;
    const nod = s.nod || 0;
    const turn = s.turn || 0; // 体を向ける量（y 軸の回転・ラジアン）
    const legL = [0.012 * wr, 0.03 * wr, 0.07 * wr - 0.005, 0.06 + 0.16 * wr, 0.22 * wr];
    const legR = [0.012 * wl, 0.03 * wl, 0.07 * wl - 0.005, 0.06 + 0.16 * wl, 0.22 * wl];
    const p = {
      hip: [(0.032 * w + sway) * m, -0.012 - 0.012 * moving - 0.004 * Math.abs(w) + breath * 0.0015, -0.004 * Math.abs(w)],
      hipRot: [0.01, st.facing * 0.5 * m + turn * 0.3, 0.055 * w * m],
      spine: [(s.sx || 0) + lean * 0.5 + emoLean * 0.6 + breath * 0.008 * m, st.facing * 0.25 * m + Math.sin(t * 0.35) * 0.02 * m + turn * 0.2, -0.04 * w * m + Math.sin(t * 0.5 + 2) * 0.01 * m],
      chest: [lean * 0.5 + emoLean * 0.4 - breath * 0.012 * m, st.facing * 0.15 * m + turn * 0.1, -0.025 * w * m],
      // 首: 体が向いたぶんは戻して、顔はカメラのほうへ。まわりを見るときは首を回す
      neck: [(s.nx || 0) * 0.5 + nod * 0.5 - emoLean * 0.3 + st.look[1] * 0.5 + Math.sin(t * 0.6 + 3) * 0.015 * m, -st.facing * 0.55 + st.look[0] * 0.45 + Math.sin(t * 0.3 + 4) * 0.04 * m + turn * 0.2, (s.nz || 0) * 0.4 + 0.02 * w],
      head: [(s.nx || 0) * 0.5 + nod * 0.5 - emoLean * 0.4 + st.look[1] * 0.5 + Math.sin(t * 0.8 + 5) * 0.012 * m, -st.facing * 0.35 + st.look[0] * 0.55 + Math.sin(t * 0.45 + 6) * 0.03 * m + turn * 0.2, (s.nz || 0) * 0.6 + 0.025 * w + Math.sin(t * 0.4 + 7) * 0.015 * m],
      lh: st.cur.l.t,
      rh: st.cur.r.t,
      lpole: st.cur.l.pole,
      rpole: st.cur.r.pole,
      lpalm: st.cur.l.palm,
      rpalm: st.cur.r.palm,
      lwrist: st.cur.l.wrist,
      rwrist: st.cur.r.wrist,
      lfing: st.cur.l.fing,
      rfing: st.cur.r.fing,
      lf: legL,
      rf: legR,
      facing: st.facing * m,
    };
    return p;
  }

  return {
    update,
    get pose() {
      return st.pose;
    },
    get debug() {
      return { gest: { ...st.gest }, action: st.action, beat: st.beat, timer: st.gestTimer, l: st.cur.l.t.map((v) => +v.toFixed(3)), r: st.cur.r.t.map((v) => +v.toFixed(3)) };
    },
    /** テスト用: 腕のポーズを決める */
    force(name) {
      if (POSES[name]) {
        st.pose = name;
        st.poseTimer = 9999;
      }
    },
    poses: Object.keys(POSES),
  };
}

export { lerp, sstep };
