import { SUPPORT_URL } from "@pandian/client";
import { textButtonUIClassName } from "@pandian/ui";
import { PAGE_HEADER_TITLE_CLASS } from "@/app/components/shared/pageHeaderStyles";

/** Where help is asked for: the project's public issue tracker. */
export default function SupportPage() {
    return (
        <div className="w-full flex flex-col px-6 h-full">
            <div className="w-full max-w-4xl m-auto flex flex-col h-full">
                <div className="flex-shrink-0 pt-6 md:pt-10 pb-0">
                    <h1 className={`${PAGE_HEADER_TITLE_CLASS} mb-3 text-gray-900`}>
                        Support
                    </h1>
                </div>
                <div className="flex-1 overflow-y-auto pb-6">
                    <p className="max-w-prose text-sm text-gray-700">
                        Report a problem or ask for help on GitHub. Issues are
                        public: don&apos;t include client names, case details or
                        other confidential information.
                    </p>
                    <p className="mt-4">
                        <a
                            href={`${SUPPORT_URL}/new`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={textButtonUIClassName({
                                size: "normal",
                                className: "px-0",
                            })}
                        >
                            Open a GitHub issue
                        </a>
                    </p>
                </div>
            </div>
        </div>
    );
}
