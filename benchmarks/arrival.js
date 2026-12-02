import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';
const rejections = new Counter('admission_rejections');
export const options = {scenarios:{submit:{executor:'constant-arrival-rate',rate:20,timeUnit:'1s',duration:'10s',preAllocatedVUs:4,maxVUs:12}},thresholds:{checks:['rate==1']}};
export default function(){
 const r=http.post((__ENV.API_URL||'http://127.0.0.1:8787')+'/api/jobs',JSON.stringify({type:'sha256',text:'faultline',priority:0,max_attempts:3}),{headers:{'Content-Type':'application/json',Authorization:'Bearer '+__ENV.OPERATOR_TOKEN,'Idempotency-Key':'k6-'+__ENV.RUN_ID+'-'+__VU+'-'+__ITER}});
 rejections.add(r.status===429?1:0);check(r,{'durably accepted':r=>r.status===200});
}
