import * as THREE from 'three';

// Original procedural demo. No model or external texture is loaded.
export function createGuide(scene) {
  const root = new THREE.Group(), head = new THREE.Group();
  scene.add(root);
  root.add(head);
  const ink = 0x152139, shell = 0xeeeaff, mint = 0x68ffdf, lilac = 0x8776ef;
  const ball = (parent, color, at, radii, glow=false) => {
    const mat = glow ? new THREE.MeshBasicMaterial({color}) :
      new THREE.MeshStandardMaterial({color, roughness:.34, metalness:.08,
        emissive:color, emissiveIntensity:.19});
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1,40,26), mat);
    mesh.position.set(...at);
    mesh.scale.set(...radii);
    parent.add(mesh);
    return mesh;
  };
  ball(head,shell,[0,0,0],[.181,.148,.151]);
  ball(head,ink,[0,-.002,.054],[.166,.124,.12]);
  ball(head,lilac,[0,.16,0],[.006,.046,.006]);
  ball(head,mint,[0,.208,0],[.021,.021,.021],true);
  ball(root,lilac,[0,-.219,-.013],[.108,.103,.093]);
  ball(root,mint,[0,-.207,.08],[.022,.022,.01],true);
  const eyes=[], hands=[];
  for (const d of [-1,1]) {
    ball(head,lilac,[.176*d,0,0],[.031,.066,.058]);
    ball(head,mint,[.19*d,0,.018],[.018,.043,.04],true);
    eyes.push(ball(head,mint,[.06*d,.014,.165],[.013,.026,.009],true));
    ball(head,0xff93ad,[.088*d,-.024,.153],[.02,.006,.007],true);
    hands.push(ball(root,shell,[.143*d,-.205,.016],[.033,.054,.046]));
  }
  const mouth=ball(head,mint,[0,-.032,.174],[.021,.004,.004],true);
  return (t,visible,speaking)=>{
    root.visible=visible;
    root.position.y=1.4+.012*Math.sin(2.4*t);
    head.rotation.y=.12*Math.sin(t);
    head.rotation.z=.05*Math.cos(1.6*t);
    for (const eye of eyes) eye.scale.y=.026*(1-.94*Math.pow(Math.max(0,Math.cos(1.8*t)),180));
    mouth.scale.y=.004+(speaking ? .018*Math.abs(Math.sin(12*t)):0);
    hands[0].rotation.z=-.4;
    hands[1].rotation.z=speaking?1.3+.4*Math.sin(9*t):.4;
    hands[1].position.y=speaking?-.155+.018*Math.sin(9*t):-.205;
  };
}
