export interface OneTimeSecret {
  label: string;
  value: string;
}

export function revealSecret(label: string, value: string): OneTimeSecret {
  return { label, value };
}
