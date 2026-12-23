import type { SharedLink, Unfurler } from './unfurler';

import type { LinkUnfurls, MessageAttachment } from '@slack/types';

const SSRN_LINK_RE = /(?:https?:\/\/)?(?:[a-z]+.)?ssrn\.com\/.*?abstract(?:id|_id)?=(\d+)/i
// SSRN's own pages are behind a Cloudflare challenge that bots can't pass,
// so fetch the metadata from Crossref: every SSRN paper has the DOI
// 10.2139/ssrn.<abstract ID>.
const CROSSREF_URL = 'https://api.crossref.org/works/10.2139/ssrn.';
const SSRN_ABSTRACT_URL = 'https://ssrn.com/abstract=';

interface ParsedSSRNEntry {
  url: string;
  title: string;
  summary: string;
  authors: string[];
  categories: string;
  date: number;
  doi: string;
};

// The parts of a Crossref work that we use.
interface CrossrefWork {
  DOI?: string;
  title?: string[];
  abstract?: string;
  author?: {given?: string; family?: string; name?: string}[];
  subject?: string[];
  posted?: {'date-parts'?: number[][]};
  published?: {'date-parts'?: number[][]};
  resource?: {primary?: {URL?: string}};
};

// Crossref abstracts are JATS XML: keep the paragraphs, drop the markup.
const jatsToText = (jats: string): string => jats
  .replace(/<\/jats:p>\s*/g, '\n\n')
  .replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .replace(/[ \t]+/g, ' ')
  .trim();

// Seconds since the epoch of a Crossref date, e.g. [[2017, 12, 18]].
const crossrefDate = (date?: {'date-parts'?: number[][]}): number | undefined => {
  const [year, month = 1, day = 1] = date?.['date-parts']?.[0] ?? [];
  return year ? Date.UTC(year, month - 1, day) / 1000 : undefined;
}

const fetchSSRNData = async (abstractID: string): Promise<Partial<ParsedSSRNEntry> | null> => {
  const response = await fetch(`${CROSSREF_URL}${abstractID}`, {
    headers: {'User-Agent': 'arxiv-slack-bot (https://github.com/nkrishnaswami/arxiv-slack-bot)'},
  });
  if (!response.ok) {
    console.error(`Error calling Crossref for SSRN ${abstractID}: ${response.status} ${await response.text()}`);
    return null;
  }
  const work: CrossrefWork = (await response.json()).message;
  return {
    url: work.resource?.primary?.URL ?? `${SSRN_ABSTRACT_URL}${abstractID}`,
    title: work.title?.[0],
    summary: work.abstract ? jatsToText(work.abstract) : undefined,
    authors: (work.author ?? []).map(
      (author) => author.name ?? [author.given, author.family].filter(Boolean).join(' ')),
    categories: work.subject?.length ? work.subject.join(', ') : undefined,
    date: crossrefDate(work.posted ?? work.published),
    doi: work.DOI,
  };
}


const formatSSRNDataAsAttachment = (ssrnData: Partial<ParsedSSRNEntry>): MessageAttachment => {
  return {
    author_name: (ssrnData.authors ?? []).join(', '),
    title: ssrnData.title,
    title_link: ssrnData.url,
    text: (ssrnData.summary ?? "") + (ssrnData.doi ? `  \nDOI: ${ssrnData.doi}` : ''),
    footer: ssrnData.categories ?? 'SSRN',
    footer_icon: 'https://papers.ssrn.com/favicon.ico',
    ts: ssrnData.date ? `${ssrnData.date}` : undefined,
    // SSRN's blue, from its logo.
    color: '#154881',
  };
}

export class SSRNUnfurler implements Unfurler {
  LINK_RE = SSRN_LINK_RE;

  getLinkUnfurls = async (links: SharedLink[]): Promise<LinkUnfurls> => {
    const unfurls: LinkUnfurls = {};
    for (const {url, abstractID} of links
      .map(({url}) => {return {url, match: url.match(SSRN_LINK_RE)}})
      .filter(({match}) => !!match)
      .map(({url, match}) => {return {url, abstractID: match[1]}})) {
	const ssrnData = await fetchSSRNData(abstractID);
	if (ssrnData) {
	  unfurls[url] = formatSSRNDataAsAttachment(ssrnData);
	}
    }
    return unfurls;
  }
}

export default SSRNUnfurler;
