import Image from "next/image";

const publisherIcons: Readonly<Record<string, string>> = {
  BBC: "bbc",
  "BBC Business": "bbc",
  "BBC Culture": "bbc",
  "BBC Politics": "bbc",
  "The Guardian": "guardian",
  ESPN: "espn",
  "The Block": "the-block",
  Decrypt: "decrypt",
  "Federal Reserve": "federal-reserve",
  Variety: "variety",
  Deadline: "deadline",
  NASA: "nasa",
  "Take-Two Interactive": "take-two",
};

export function PublisherAvatar({ source, className = "" }: { source: string; className?: string }) {
  const icon = Object.hasOwn(publisherIcons, source) ? publisherIcons[source] : null;
  return <span className={"source-avatar publisher-avatar " + className} aria-hidden="true">
    {icon ? <Image unoptimized src={"/publishers/" + icon + ".webp"} alt="" width={96} height={96} />
      : source.trim().split(/\s+/).slice(0, 2).map((word) => word[0]).join("").toUpperCase()}
  </span>;
}
