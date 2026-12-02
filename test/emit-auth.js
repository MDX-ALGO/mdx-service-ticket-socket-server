const { spawn } = require("child_process");
const http = require("http");
const path = require("path");

const PORT = 34567;
const SECRET = "test-emit-secret";

function start(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(__dirname, ".."),
      env: { ...process.env, PORT: String(PORT), ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("server did not start: " + log));
    }, 5000);
    child.stdout.on("data", (chunk) => {
      log += chunk.toString();
      if (log.includes("running on port")) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error("server exited " + code + ": " + log));
    });
  });
}

function post(headers, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: PORT,
        path: "/emit",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      }
    );
    req.on("error", reject);
    req.end(payload);
  });
}

async function main() {
  const body = { event: "ticket:created", room: "service-tickets", data: {} };

  let child = await start({ SOCKET_EMIT_SECRET: "" });
  let status = await post({}, body);
  if (status !== 401) {
    throw new Error("unset secret expected 401, got " + status);
  }
  child.kill();
  await new Promise((resolve) => child.on("exit", resolve));

  child = await start({ SOCKET_EMIT_SECRET: SECRET });
  status = await post({ "x-emit-secret": "wrong" }, body);
  if (status !== 401) {
    throw new Error("wrong secret expected 401, got " + status);
  }
  status = await post({ "x-emit-secret": SECRET }, body);
  if (status !== 200) {
    throw new Error("matching secret expected 200, got " + status);
  }
  child.kill();
  await new Promise((resolve) => child.on("exit", resolve));
  console.log("emit auth ok");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
