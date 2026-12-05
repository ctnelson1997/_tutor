import { Alert } from 'react-bootstrap';
import { branding } from '../config/branding';

/** A share or embed link naming a language this build doesn't run (#55). */
export default function UnknownLanguage({ lang }: { lang: string }) {
  return (
    <div className="warning-page p-4">
      <Alert variant="danger">
        <Alert.Heading>Unknown language</Alert.Heading>
        <p>
          This link is for <code>{lang}</code>, a language {branding.appName} doesn't run, so its code isn't shown or run here.
        </p>
        <a className="btn btn-primary" href="#/">Go to {branding.appName}</a>
      </Alert>
    </div>
  );
}
