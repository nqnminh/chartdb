import { Spinner } from '@/components/spinner/spinner';
import React, { useCallback, useEffect, useRef } from 'react';
import { useLoaderData, useNavigate } from 'react-router-dom';
import type { TemplatePageLoaderData } from '../template-page/template-page';
import { convertTemplateToNewDiagram } from '@/templates-data/template-utils';
import type { Diagram } from '@/lib/domain/diagram';
import { useStorage } from '@/hooks/use-storage';
import { LocalConfigProvider } from '@/context/local-config-context/local-config-provider';
import { AppStorageProvider } from '@/context/storage-context/app-storage-provider';
import { ThemeProvider } from '@/context/theme-context/theme-provider';
import { SERVER_MODE } from '@/lib/env';
import { generateDiagramId } from '@/lib/utils';

export const CloneTemplateComponent: React.FC = () => {
    const navigate = useNavigate();
    const { addDiagram, deleteDiagram } = useStorage();
    const clonedBefore = useRef<boolean>(false);
    const data = useLoaderData() as TemplatePageLoaderData;

    const template = data.template;

    const cloneTemplate = useCallback(async () => {
        if (!template) {
            return;
        }

        if (clonedBefore.current) {
            return;
        }

        clonedBefore.current = true;
        const templateDiagram = convertTemplateToNewDiagram(template);
        // Template ids are fixed; on a shared server every clone needs its own id.
        const diagram = SERVER_MODE
            ? { ...templateDiagram, id: generateDiagramId() }
            : templateDiagram;

        await deleteDiagram(diagram.id);

        const now = new Date();
        const diagramToAdd: Diagram = {
            ...diagram,
            createdAt: now,
            updatedAt: now,
        };

        await addDiagram({ diagram: diagramToAdd });
        navigate(`/diagrams/${diagramToAdd.id}`);
    }, [addDiagram, deleteDiagram, navigate, template]);

    useEffect(() => {
        if (!template) {
            navigate('/templates');
        } else {
            cloneTemplate();
        }
    }, [template, navigate, cloneTemplate]);

    return (
        <section className="flex w-screen flex-col bg-background">
            <Spinner size={'large'} className="mt-20 text-pink-600" />
        </section>
    );
};

export const CloneTemplatePage: React.FC = () => (
    <LocalConfigProvider>
        <AppStorageProvider>
            <ThemeProvider>
                <CloneTemplateComponent />
            </ThemeProvider>
        </AppStorageProvider>
    </LocalConfigProvider>
);
