import { Avatar, type AvatarPerson } from "@arg/ui";

export type TeamPerson = AvatarPerson & { display: string };

export function TeamAvatar({ person }: { person: TeamPerson }) {
  return <Avatar person={person} />;
}

export default TeamAvatar;
