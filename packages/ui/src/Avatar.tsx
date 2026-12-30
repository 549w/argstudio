import type { ReactNode } from "react";

export type AvatarPerson = {
  display?: string | null;
  name?: string | null;
  avatar?: string | null;
};

export function initialOf(name: string | null | undefined) {
  const text = (name ?? "").trim();
  return text ? Array.from(text)[0]!.toUpperCase() : "·";
}

export function Avatar({
  person,
  size,
  className,
}: {
  person: AvatarPerson;
  size?: number;
  className?: string;
}) {
  const display = person.display ?? person.name ?? "";
  return (
    <span
      className={
        className ? `team-avatar ${className}` : "team-avatar"
      }
      style={size ? { width: size, height: size } : undefined}
      title={display || undefined}
    >
      {person.avatar ? (
        <img src={person.avatar} alt="" />
      ) : (
        initialOf(display)
      )}
    </span>
  );
}

export function UserName({ children }: { children: ReactNode }) {
  return <span className="user-name">{children}</span>;
}
