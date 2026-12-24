// node payroll.mjs [speed] : proves payroll.sql in the throwaway container pf-spike02.
// Default: takes each safeguard out in turn and expects payroll.sql to notice, then lets two machines collide.
// speed: 3 million rows, about a minute.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'

const psql = (db, sql, flags = []) => new Promise(done => {
  const p = spawn('docker', ['exec', '-i', 'pf-spike02', 'psql', '-U', 'postgres', '-d', db, '-tA', ...flags, '-f', '-'])
  let out = ''
  p.stdout.on('data', b => (out += b)); p.stderr.on('data', b => (out += b))
  p.on('close', () => done(out)); p.stdin.end(sql)
})
const fresh = async db => { await psql('postgres', `drop database if exists ${db};\ncreate database ${db};`) }
const sql = readFileSync(new URL('payroll.sql', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const inList = ' and shop_id = any((select org.shops())::bigint[])'
const line = part => s => s.split('\n').filter(l => !l.includes(part)).join('\n')
const without = {
  'written branch must be in the entity': s => s.replaceAll(inList, ''),
  'written branch must be named': s => s.replaceAll('shop_id = org.shop() and ', ''),
  'only for inserts, not for updates': s => s.replace('for update using (shop_id = org.shop()' + inList + ')', 'for update using (true)'),
  'readable branches are listed': s => s.replace('for select using (shop_id = any((select org.shops())::bigint[]))', 'for select using (true)'),
  'employer row security': s => s.replace('alter table payroll.%s enable row level security', 'select 1'),
  'lump sum or payroll, not both': s => s.replace(/  constraint one_source[^\n]*\n[^\n]*\n/, ''),
  'expenses without dates are left alone': s => s.replace('where (period_start is not null and reverses_id', 'where (reverses_id'),
  'reversed expenses are left alone': s => s.replace(' and reverses_id is null and reversed_by_id is null),', '),'),
  'reversals are checked': line('create trigger reverse after'),
  'the program cannot mark a reversal': s => s.replace('period_end,reverses_id) on finance.expense to pf_app', 'period_end,reverses_id,reversed_by_id) on finance.expense to pf_app'),
  'the reversal function is not for the program': line('revoke execute on function finance.reverse()'),
  'reversed once': s => s.replace('unique(shop_id,reverses_id), ', ''),
  'one slip per day': s => s.replace(/,\n  constraint one_slip[^\n]*\n/, ');\n'),
  'closed stays closed': line('create trigger closed'),
  'closed also looks at the old row': s => s.replace("(case when tg_op<>'INSERT' then to_jsonb(old) end),", "(case when tg_op='DELETE' then to_jsonb(old) end),"),
  'cost stays in the company': s => s.replace('foreign key(legal_entity_id,shop_id) references org.shop(legal_entity_id,id));\ncreate table payroll.payroll_settlement', 'foreign key(shop_id) references org.shop);\ncreate table payroll.payroll_settlement'),
  'commission settles once': s => s.replace(', unique(shop_id,commission_entry_id)', ''),
  'commission has a branch': line('check(num_nonnulls(commission_entry_id'),
}
let bad = 0
const say = (ok, what, got = '') => { if (!ok) bad++; console.log(ok ? 'ok ' : 'BAD', what, got) }

async function safeguards() {
  const base = await fresh('pf_base').then(() => psql('pf_base', sql))
  say(!base.includes('ERROR'), `payroll.sql: ${base.split('\n').filter(l => l.startsWith('ok')).length} checks`, base.match(/ERROR.*/)?.[0])
  const work = Object.entries(without).map((e, i) => [...e, `pf_cut${i}`])
  await Promise.all([0, 1, 2, 3].map(async () => {
    for (let w; (w = work.shift());) {
      const [name, cut, db] = w, s = cut(sql)
      if (s === sql) { say(false, name, 'nothing was cut'); continue }
      await fresh(db)
      const e = (await psql(db, s)).match(/ERROR: +(.*)/)?.[1]
      say(!!e, `without "${name}"`, e ?? 'NOT NOTICED')
      await psql('postgres', `drop database ${db};`)
    }
  }))
}

async function collide() {
  const as = "\\set VERBOSITY sqlstate\nset role pf_app; set pf.legal_entity_id='1'; set pf.shop_ids='{11,12}'; set pf.shop_id='11';\n"
  const pair = async (first, second) => {
    const a = psql('pf_base', `${as}begin; ${first} select pg_sleep(1.5); commit;`)
    await new Promise(r => setTimeout(r, 700))
    return [await psql('pf_base', as + second), await a]
  }
  const lump = "insert into finance.expense(shop_id,amount,payroll_run_id,period_start,period_end) values(11,5,"
  let [b, a] = await pair(lump + "9,'2027-05-01','2027-05-31');", lump + "null,'2027-05-10','2027-05-20');")
  say(b.includes('23P01') && !a.includes('ERROR'), 'lump sum entered while payroll closes is refused')
  await psql('pf_base', as + "insert into finance.expense(shop_id,amount,period_start,period_end) values(11,77,'2027-08-01','2027-08-31');")
  const undo = "insert into finance.expense(shop_id,amount,period_start,period_end,reverses_id) select shop_id,-amount,period_start,period_end,id from finance.expense where amount=77;"
  ;[b, a] = await pair(undo, undo)
  say(b.includes('23505') && !a.includes('ERROR'), 'two machines reverse one expense: it is reversed once')
  await psql('pf_base', as + "insert into payroll.payroll_run values(1,3),(1,4); insert into payroll.payslip values(1,30,3,88,'monthly','2027-06-01','2027-06-30');")
  const close = "select 'was '||status from payroll.payroll_run where id=4 for no key update; update payroll.payroll_run set status='closed' where id=4;"
  ;[b, a] = await pair(close, close)
  say(a.includes('was draft') && !a.includes('ERROR') && b.includes('was closed') && b.includes('PF001'), 'two machines close one run: it closes once')
  ;[b, a] = await pair("update payroll.payroll_run set status='closed' where id=3;", 'insert into payroll.payslip_shop_cost values(1,30,11,1);')
  say(b.includes('PF001') && !a.includes('ERROR'), 'a line added while its run closes is refused')
}

async function speed() {
  await fresh('pf_speed')
  await psql('pf_speed', `create schema p; create function p.shops() returns bigint[] language sql stable as $$ select nullif(current_setting('pf.shop_ids',true),'')::bigint[] $$;
    create table p.new_way(shop_id bigint, id bigint, at timestamptz, amount bigint);
    insert into p.new_way select 1+(g%20), g, timestamptz '2024-01-01'+(g/3000000.0*1000)*interval '1 day', g%500 from generate_series(1,3000000) g;
    create table p.old_way as table p.new_way; create index on p.new_way(shop_id,at); create index on p.old_way(shop_id,at); analyze;
    alter table p.new_way enable row level security; create policy s on p.new_way using (shop_id = any((select p.shops())::bigint[]));
    alter table p.old_way enable row level security; create policy s on p.old_way using (shop_id = current_setting('pf.shop_id')::bigint);
    grant usage on schema p to pf_app; grant select on all tables in schema p to pf_app;`)
  const month = "at>='2026-03-01' and at<'2026-04-01'"
  const q = {
    'one branch, old': `select set_config('pf.shop_id','7',true); select sum(amount) from p.old_way where shop_id=7 and ${month};`,
    'one branch, new': `select set_config('pf.shop_ids','{7}',true); select sum(amount) from p.new_way where shop_id=7 and ${month};`,
    'five branches, new': `select set_config('pf.shop_ids','{1,2,3,4,5}',true); select shop_id,sum(amount) from p.new_way where ${month} group by 1;`,
  }
  for (const round of ['warm up', 'measured', 'measured']) for (const [name, body] of Object.entries(q)) {
    const out = await new Promise(done => {
      const p = spawn('docker', ['exec', '-i', 'pf-spike02', 'pgbench', '-h', '127.0.0.1', '-U', 'pf_app', '-n', '-c', '4', '-j', '4', '-T', '4', '-f', '/dev/stdin', 'pf_speed'])
      let o = ''; p.stdout.on('data', b => (o += b)); p.stderr.on('data', b => (o += b)); p.on('close', () => done(o)); p.stdin.end(`begin; ${body} commit;`)
    })
    console.log(round, name, out.match(/latency average = .*/)?.[0] ?? out)
  }
  await psql('postgres', 'drop database pf_speed;')
}

if (process.argv[2] === 'speed') await speed()
else { await safeguards(); await collide(); await psql('postgres', 'drop database pf_base;') }
process.exit(bad ? 1 : 0)
