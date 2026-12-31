export function Statusbar({
  saveStatus,
  submitted,
  submissionText,
  pendingSubmission,
  recordingFailure,
  onRetryRecord,
  leading,
}: {
  saveStatus: string;
  submitted?: boolean;
  submissionText?: string;
  pendingSubmission?: boolean;
  recordingFailure?: string;
  onRetryRecord?: () => void;
  leading?: string;
}) {
  return (
    <footer className="statusbar">
      {leading ? <span>{leading}</span> : <span>{saveStatus}</span>}
      {submissionText ? (
        <span>{submissionText}</span>
      ) : submitted ? (
        <span>已提交</span>
      ) : null}
      {pendingSubmission ? <span>待确认提交</span> : null}
      {recordingFailure ? (
        <span role="status">
          {recordingFailure}
          {onRetryRecord ? (
            <button type="button" onClick={onRetryRecord}>
              重试录制
            </button>
          ) : null}
        </span>
      ) : null}
      <a
        className="statusbar-beian"
        href="https://beian.miit.gov.cn/"
        target="_blank"
        rel="noopener noreferrer"
      >
        苏ICP备2026015844号
      </a>
    </footer>
  );
}
