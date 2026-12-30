import { Icon } from "@arg/ui";
import type { LocalEntry } from "../../library";
import { formatStamp } from "../../app/display";
import "../../styles/components/WelcomePage.css";

export function WelcomePage({
  recent,
  onOpen,
  onGoLibrary,
}: {
  recent: LocalEntry[];
  onOpen: (entry: LocalEntry) => void;
  onGoLibrary: () => void;
}) {
  return (
    <div className="welcome-page">
      <section className="hero">
        <div className="hero-copy">
          <span className="hero-label">ARGUMENT STUDIO</span>
          <h1>法律论证工作台</h1>
          <p>从裁判原文标出命题、构造关系，并以论证图检视说理结构。</p>
        </div>
        <div className="hero-graph" aria-hidden="true">
          <span className="hg-one">P4</span>
          <span className="hg-two">P5</span>
          <span className="hg-three">J</span>
          <span className="hg-four">M</span>
          <span className="hg-five">P6</span>
          <i />
          <i />
          <i />
          <i />
        </div>
      </section>
      <section className="welcome-list">
        <div className="section-heading">
          <h2>最近打开</h2>
          <button type="button" className="link-action" onClick={onGoLibrary}>
            查看我的文书
            <Icon name="arrow-right" size={14} />
          </button>
        </div>
        {!recent.length ? (
          <p className="empty-message">还没有文书</p>
        ) : (
          <div className="list-rows">
            {recent.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className="resource-row"
                onClick={() => onOpen(entry)}
              >
                <span className="resource-icon">
                  <Icon name="file-text" size={16} />
                </span>
                <span className="resource-main">
                  <strong>{entry.title}</strong>
                  <small>我的文书 · 更新于 {formatStamp(entry.updated)}</small>
                </span>
                <span className="row-arrow">
                  <Icon name="arrow-right" size={15} />
                </span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
