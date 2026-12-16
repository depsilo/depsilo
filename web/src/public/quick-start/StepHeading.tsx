interface Props {
  /** Id of the title, for the step's aria-labelledby. */
  id?: string
  number: number
  title: string
  description?: string
  /**
   * Renders spans instead of a heading, for a step that is itself a
   * disclosure summary (a summary cannot hold a heading).
   */
  inline?: boolean
}

/**
 * A numbered Quick Start step row: the number in a 24px ring (the Overview
 * guide's step number), the title at 13/20 600 and one 12/18 line on what to
 * do. Every pane uses it, so the numbers share one column and each step's
 * body lines up under its title (.qs-step-body).
 */
export default function StepHeading({ id, number, title, description, inline = false }: Props) {
  const Title = inline ? 'span' : 'h3'
  const Description = inline ? 'span' : 'p'
  return (
    <span data-quickstart-step className="qs-step-head">
      <span aria-hidden="true" data-quickstart-step-number className="qs-step-n">{number}</span>
      <span className="qs-step-text">
        <Title id={id} className="qs-step-title">{title}</Title>
        {description && <Description className="qs-step-desc">{description}</Description>}
      </span>
    </span>
  )
}
