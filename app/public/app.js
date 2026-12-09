const statusDot = document.querySelector("#status-dot");
const statusText = document.querySelector("#status-text");

try {
  const response = await fetch("/api/health", { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error("Service unavailable");
  const health = await response.json();
  if (health.status !== "ok") throw new Error("Service unavailable");
  statusDot.classList.add("online");
  statusText.textContent = "Сервис доступен";
} catch {
  statusDot.classList.add("offline");
  statusText.textContent = "Сервис временно недоступен";
}

