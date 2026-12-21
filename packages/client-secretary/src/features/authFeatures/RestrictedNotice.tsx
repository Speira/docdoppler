import { Link } from '@tanstack/react-router'
import { ArrowLeft, Lock } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '#/components/ui/button'

/**
 * Full-page notice for a screen the signed-in role may not use (a typed or
 * bookmarked URL — the links to it are hidden for that role).
 */
export function RestrictedNotice({ title, description }: { title: string; description: string }) {
  const { t } = useTranslation()
  return (
    <div className="page-wrap py-16">
      <div className="island-shell mx-auto flex max-w-md flex-col items-center gap-3 rounded-2xl px-6 py-12 text-center">
        <span className="row-meta" aria-hidden="true">
          <Lock className="h-7 w-7" />
        </span>
        <h1 className="display-title text-xl font-bold">{title}</h1>
        <p className="row-meta max-w-sm text-sm">{description}</p>
        <Button asChild size="sm" variant="secondary" className="mt-1">
          <Link to="/patients">
            <ArrowLeft />
            {t('Retour à la liste des patients')}
          </Link>
        </Button>
      </div>
    </div>
  )
}
