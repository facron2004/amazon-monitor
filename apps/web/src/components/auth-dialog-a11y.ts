export function nextAuthTabTarget(currentIndex: number, count: number, shiftKey: boolean): number | null {
  if (count <= 0) return null;
  const inside = currentIndex >= 0 && currentIndex < count && (shiftKey ? currentIndex > 0 : currentIndex < count - 1);
  if (inside) return null;
  return shiftKey ? count - 1 : 0;
}

export function nextAuthMode(
  current: "login" | "register",
  key: "ArrowLeft" | "ArrowRight" | "Home" | "End"
): "login" | "register" {
  if (key === "Home") return "login";
  if (key === "End") return "register";
  const modes = ["login", "register"] as const;
  const index = modes.indexOf(current);
  return key === "ArrowRight"
    ? modes[(index + 1) % modes.length]!
    : modes[(index + modes.length - 1) % modes.length]!;
}
