import { h, menu } from "./ui.js";

export const brand = () => h("a", { class: "brand", href: "#/" }, h("img", { src: "/logo.svg", alt: "", width: "32", height: "32" }), h("span", {}, "Экспертная оценка"));

export const footer = () => h("footer", { class: "footer" },
  h("span", {}, "© 2026 Калков Дмитрий"),
  h("a", { href: "mailto:DmitreyRUS@yandex.ru" }, "DmitreyRUS@yandex.ru"),
  h("a", { href: "https://t.me/dmitryrus90", target: "_blank", rel: "noopener noreferrer" }, "Telegram"),
  h("a", { href: "https://github.com/DmitryRUS90", target: "_blank", rel: "noopener noreferrer" }, "GitHub"));

/** The signed-in frame: logo, sections and the account menu. */
export function appFrame(ctx, section, ...content) {
  const link = (href, label, name) => h("a", { href, class: section === name ? "current" : "", "aria-current": section === name ? "page" : undefined }, label);
  return [
    h("header", { class: "topbar" }, brand(),
      h("nav", {}, ctx.workspace ? [link("#/", "Исследования", "researches"), link("#/experts", "Эксперты", "experts")] : link("#/", "Мои исследования", "researches")),
      menu(`${ctx.user.displayName} ▾`, [
        { label: "Сменить пароль", note: ctx.user.login, action: () => ctx.changePassword() },
        { label: "Выйти", action: () => ctx.signOut() },
      ], { className: "btn account" })),
    h("main", { class: "page" }, content),
    footer(),
  ];
}
