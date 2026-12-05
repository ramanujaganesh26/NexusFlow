import { SpanStatusCode, trace } from "@opentelemetry/api";
import type { Attributes, Span } from "@opentelemetry/api";

const tracer = trace.getTracer("nexusflow", "2.0.0");

export async function withSpan<T>(
    name: string,
    attributes: Attributes,
    fn: (span: Span) => Promise<T>
): Promise<T> {
    return tracer.startActiveSpan(name, { attributes }, async span => {
        try {
            const result = await fn(span);
            span.setStatus({ code: SpanStatusCode.OK });
            return result;
        } catch (error) {
            span.recordException(
                error instanceof Error ? error : new Error(String(error))
            );
            span.setStatus({
                code: SpanStatusCode.ERROR,
                message: error instanceof Error ? error.message : String(error)
            });
            throw error;
        } finally {
            span.end();
        }
    });
}
