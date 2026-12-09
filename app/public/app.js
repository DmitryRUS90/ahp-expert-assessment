const statusDot = document.querySelector("#status-dot");
const statusText = document.querySelector("#status-text");
const loginForm = document.querySelector("#login-form");
const authMessage = document.querySelector("#auth-message");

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

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = loginForm.querySelector("button");
  const form = new FormData(loginForm);
  button.disabled = true;
  authMessage.classList.remove("error");
  authMessage.textContent = "Выполняется вход…";
  try {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ login: form.get("login"), password: form.get("password") }),
      credentials: "same-origin",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Не удалось выполнить вход.");
    authMessage.textContent = `Вы вошли как ${result.user.login}. Раздел исследований появится в следующем обновлении.`;
    loginForm.reset();
  } catch (error) {
    authMessage.classList.add("error");
    authMessage.textContent = error instanceof Error ? error.message : "Не удалось выполнить вход.";
  } finally {
    button.disabled = false;
  }
});