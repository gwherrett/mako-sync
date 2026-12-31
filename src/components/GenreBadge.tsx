import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export type GenreBadgeKind = 'superGenre' | 'suggested' | 'genre' | 'overridden' | 'none';

/**
 * Colours are the genre badge tokens in src/index.css. The backgrounds are solid,
 * so the text stays readable on hovered and selected rows. GenreBadge.test.tsx checks
 * their contrast.
 */
const KIND_CLASSES: Record<GenreBadgeKind, string> = {
  superGenre: 'border-super-genre-border bg-super-genre text-super-genre-foreground',
  /** A SuperGenre the user hasn't accepted yet */
  suggested: 'border-dashed border-super-genre-foreground bg-super-genre text-super-genre-foreground',
  genre: 'border-genre-border bg-genre text-genre-foreground',
  overridden: 'border-genre-override-border bg-genre-override text-genre-override-foreground',
  /** Unmapped, or no genre */
  none: 'border-dashed border-genre-none-border bg-genre-none text-genre-none-foreground',
};

interface GenreBadgeProps extends React.HTMLAttributes<HTMLDivElement> {
  kind: GenreBadgeKind;
}

/** The one badge style for genres and SuperGenres. It has no hover colour, because it isn't clickable. */
export function GenreBadge({ kind, className, ...props }: GenreBadgeProps) {
  return <Badge variant="outline" className={cn(KIND_CLASSES[kind], className)} {...props} />;
}
