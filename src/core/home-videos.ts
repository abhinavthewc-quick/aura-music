/* Top language-hit music videos for the Home "Music videos for you" row.
   Admin picks from the manifest come first; these fill the rest, so the row
   only shows YouTube music videos and never falls back to library songs. */
export interface HomeVideo {
  id: string;
  title: string;
  artist: string;
  language: string;
  views: string;
}

export const TOP_LANGUAGE_VIDEOS: HomeVideo[] = [
  /* Malayalam */
  { id: 'kzpS-A3QJqE', title: 'Pallichattambi', artist: 'Jakes Bejoy · Vishal Mishra', language: 'Malayalam', views: '53M views' },
  { id: 'msjA3KVNH7g', title: 'Asalayavale', artist: 'Jakes Bejoy · Sid Sriram', language: 'Malayalam', views: '37M views' },
  { id: 'rVYbguORmT4', title: 'Mathara', artist: 'Jakes Bejoy · Shreya Ghoshal', language: 'Malayalam', views: '23M views' },
  /* Tamil */
  { id: 'OZsEX6C9djo', title: 'FA FA FA', artist: 'Sai Abhyankkar · Thamizh Aadhavan', language: 'Tamil', views: '23M views' },
  { id: 'b68HETiNO98', title: 'Pavazha Malli', artist: 'Sai Abhyankkar', language: 'Tamil', views: '423M views' },
  { id: 'BDLqVhpPYTw', title: 'Ala Bolelo', artist: 'Anirudh Ravichander', language: 'Tamil', views: '84M views' },
  /* Telugu */
  { id: 'JqFzhcWo3EU', title: 'Yeshanagula', artist: 'Anirudh Ravichander', language: 'Telugu', views: '261M views' },
  { id: 'zoBTw-1vzyY', title: 'Endhayya Saami', artist: 'Ajay-Atul', language: 'Telugu', views: '90M views' },
  { id: '5vrntlvQor8', title: 'Aaya Sher', artist: 'Anirudh Ravichander', language: 'Telugu', views: '22M views' },
  /* Hindi */
  { id: 'v5jVX0QYwQo', title: 'Shararat', artist: 'Shashwat Sachdev', language: 'Hindi', views: '196M views' },
  { id: 'hPZcZpNn3KY', title: 'Rana Ji 2.0', artist: 'Tanishk Bagchi · Alka Yagnik', language: 'Hindi', views: '53M views' },
  { id: 'J_d_Q3pTYcc', title: 'Chunnari Chunnari', artist: 'Akshay & IP', language: 'Hindi', views: '131M views' },
  /* Kannada */
  { id: 'xvT1jH8B9AM', title: 'Kalyani', artist: 'ARJN · Shreya Ghoshal', language: 'Kannada', views: '436M views' },
  { id: 'h13lbNkUaEg', title: 'Masth Malaika', artist: 'B. Ajaneesh Loknath', language: 'Kannada', views: '88M views' },
  /* Punjabi */
  { id: 'XO1h5G6xytU', title: 'Pokito', artist: 'Diljit Dosanjh · Daddy Yankee', language: 'Punjabi', views: '79M views' },
  { id: '78iVnV4HU9Y', title: 'Straight Up', artist: 'Karan Aujla', language: 'Punjabi', views: '32M views' },
];

export function videoThumbUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;
}
