// Test-only sample farm used by the harness. Never shipped with the app.
(function(){
  function iso(daysAgo){ var d=new Date(); d.setDate(d.getDate()-daysAgo); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
  var eggs=[], feedLogs=[], expenses=[], incomes=[];
  for(var i=0;i<60;i++){
    eggs.push({id:'egg'+i, date:iso(i), total: 80+Math.round(15*Math.sin(i/4))+(i%3), note:'', species:'hen'});
    feedLogs.push({id:'feed'+i, date:iso(i), feedType: i%2?'Layer mash':'Grower mash', quantityKg: 14+(i%4), cost: 0, note:''});
  }
  for(var m=0;m<180;m+=6){
    expenses.push({id:'exp'+m, date:iso(m), category: ['Feed','Labour','Vaccines & Medication','Utilities','Transport'][m/6%5], amount: 1500+((m*37)%2500), note:'Test expense'});
    incomes.push({id:'inc'+m, date:iso(m+2), category: ['Egg Sales','Milk Sales','Bird Sales','Pig Sales'][m/6%4], amount: 2500+((m*53)%3500), note:'Test income'});
  }
  window.__SEED_STATE = {
    version:1,
    settings:{ displayCurrency:'KES', traySize:30, language:'en',
      farmSetup:{ completed:true, categories:{livestock:true, crops:true}, species:['poultry','cattle','goatsheep','pigs','rabbits'] } },
    flock:[
      {id:'b1', gender:'female', count:140, dateAdded:iso(300), birthDate:iso(300), source:'Bought as chicks', removals:[{id:'r1', count:4, reason:'died', date:iso(20)},{id:'r2', count:6, reason:'sold', date:iso(5), amount:4200, buyer:'Mama Njeri'}]},
      {id:'b2', gender:'male', count:12, dateAdded:iso(300), birthDate:iso(300), source:'Bought as chicks', removals:[]},
      {id:'b3', gender:'unsexed', count:60, dateAdded:iso(18), birthDate:iso(18), source:'Hatched on the farm', removals:[{id:'r3', count:2, reason:'died', date:iso(3)}]}
    ],
    eggs:eggs, eggLosses:[{id:'el1', date:iso(1), count:30, reason:'sold', amount:600, buyer:'Shop'}],
    broodings:[{id:'br1', dateStarted:iso(10), eggsGiven:12, species:'hen', status:'brooding'}],
    expenses:expenses, incomes:incomes,
    healthRecords:[
      {id:'h1', date:iso(40), type:'vaccination', title:'Newcastle disease booster', batchId:'b1', nextDueDate:iso(4), note:''},
      {id:'h2', date:iso(10), type:'treatment', title:'Coccidiostat in water', batchId:'b3', nextDueDate:iso(-3), note:''},
      {id:'h3', date:iso(2), type:'checkup', title:'Routine flock check', batchId:null, nextDueDate:iso(-20), note:''}
    ],
    feedLogs:feedLogs, customers:[{id:'c1', name:'Mama Njeri', phone:''}],
    livestock:{
      cattle:{herd:[], journal:[{id:'j1',date:iso(0),quantity:42},{id:'j2',date:iso(1),quantity:40},{id:'j3',date:iso(2),quantity:39}],
        animals:[
          {id:'cow1', name:'Daisy', tag:'KF-001', type:'cow', sex:'female', breed:'Friesian', dob:iso(1500), dateAdded:iso(900), source:'bought', status:'active'},
          {id:'cow2', name:'Bella', tag:'KF-002', type:'cow', sex:'female', breed:'Ayrshire', dob:iso(1300), dateAdded:iso(800), source:'bought', status:'active'},
          {id:'cow3', name:'Zawadi', tag:'KF-003', type:'heifer', sex:'female', breed:'Friesian', dob:iso(600), dateAdded:iso(600), source:'born', status:'active'},
          {id:'cow4', name:'Baraka', tag:'KF-004', type:'calf', sex:'male', breed:'Friesian', dob:iso(25), dateAdded:iso(25), source:'born', damId:'cow1', status:'active', bottleFed:true, fullLitres:4, weanWeeks:12}
        ],
        services:[{id:'s1', animalId:'cow2', date:iso(120), method:'ai', status:'pregnant', sire:'Bull X'}],
        calvings:[{id:'cv1', damId:'cow1', serviceId:null, date:iso(25), calfIds:['cow4'], note:''}], records:[]},
      goatsheep:{herd:[{id:'g1', dateAdded:iso(200), label:'Galla goats', count:14, source:'Bought', removals:[{id:'gr1',count:2,reason:'sold',date:iso(15),amount:9000}]}], journal:[]},
      pigs:{herd:[{id:'p1', dateAdded:iso(90), label:'Large White', count:8, source:'Bought', removals:[]}], journal:[]},
      rabbits:{herd:[{id:'rb1', dateAdded:iso(60), label:'New Zealand White', count:24, source:'Born', removals:[{id:'rr1',count:1,reason:'died',date:iso(7)}]}], journal:[]},
      horses:{herd:[], journal:[]}
    },
    crops:{entries:[]},
    feedStock:{ onHandKg:160, lowStockKg:50, restocks:[{id:'rs1', date:iso(12), feedType:'Layer mash', quantityKg:350}] },
    trash:[]
  };
})();
