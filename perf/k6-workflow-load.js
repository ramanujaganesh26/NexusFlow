import http from "k6/http";
import { check, sleep } from "k6";

export const options = {
    stages: [
        { duration: "10s", target: 10 },
        { duration: "20s", target: 25 },
        { duration: "10s", target: 0 }
    ],
    thresholds: {
        http_req_failed: ["rate<0.02"],
        http_req_duration: ["p(95)<500"]
    }
};

const BASE_URL = __ENV.API_URL || "http://localhost:5000";
const TOKEN = __ENV.API_TOKEN || "";
const WORKFLOW_ID = __ENV.WORKFLOW_ID || "1";

export default function () {
    const health = http.get(`${BASE_URL}/api/health/live`);
    check(health, { "health 200": r => r.status === 200 });

    if (TOKEN) {
        const headers = {
            Authorization: `Bearer ${TOKEN}`,
            "Content-Type": "application/json"
        };
        const listRes = http.get(`${BASE_URL}/api/workflows`, { headers });
        check(listRes, { "list workflows 200": r => r.status === 200 });

        const queueRes = http.post(
            `${BASE_URL}/api/workflows/${WORKFLOW_ID}/queue`,
            JSON.stringify({ executionMode: "simulation" }),
            { headers }
        );
        check(queueRes, { "queue 202": r => r.status === 202 });
    }

    sleep(0.5);
}
