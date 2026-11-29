// k6 run -e BASE_URL=http://localhost:3000 -e API_KEY=gpt_... load/k6.js
import http from "k6/http";
import { check, sleep } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3000";
const AUTH = { headers: { authorization: `Bearer ${__ENV.API_KEY}` } };
const JSON_AUTH = { headers: { ...AUTH.headers, "content-type": "application/json" } };

export const options = {
  scenarios: {
    readers: {
      executor: "ramping-vus",
      exec: "read",
      stages: [
        { duration: "10s", target: 50 },
        { duration: "30s", target: 50 },
        { duration: "5s", target: 0 },
      ],
    },
    alerts: { executor: "constant-arrival-rate", exec: "alerts", rate: 5, timeUnit: "1s", duration: "40s", preAllocatedVUs: 10 },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{scenario:readers}": ["p(95)<300"],
    "http_req_duration{scenario:alerts}": ["p(95)<500"],
  },
};

export function read() {
  const res = http.batch([`${BASE}/v1/prices/latest?gpu=H100`, `${BASE}/v1/prices/history?gpu=H100&bucket=hour`, `${BASE}/v1/collectors`]);
  check(res[0], { "latest 200": (r) => r.status === 200 });
  check(res[1], { "history 200": (r) => r.status === 200 });
  sleep(0.5); // think time
}

export function alerts() {
  const body = JSON.stringify({ gpuModel: "H100", maxPricePerGpuHour: 0.01, webhookUrl: "https://example.com/hook" });
  const created = http.post(`${BASE}/v1/alerts`, body, JSON_AUTH);
  check(created, { "alert 201": (r) => r.status === 201 });
  if (created.status === 201)
    check(http.del(`${BASE}/v1/alerts/${created.json("id")}`, null, AUTH), { "delete 204": (r) => r.status === 204 });
}
